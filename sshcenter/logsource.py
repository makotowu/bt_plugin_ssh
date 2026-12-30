# -*- coding: utf-8 -*-
"""Complete readers for SSH authentication logs.

LogReader reads every matching syslog file (active file plus all rotations,
including .gz), newest first, and falls back to systemd journal when files do
not yield any event. There is no artificial cap on file count, byte volume,
event count or journal lines: every event inside the requested range is
returned. It never touches SQLite, never writes during a read and never raises
for an unavailable source; callers receive an honest SourceMeta.
"""

import gzip
import os
import re
import threading
import time
import zlib
from collections import OrderedDict
from datetime import datetime

from . import logparse as P

FUTURE_SKEW_SECONDS = 300
READ_CHUNK = 64 * 1024
FILE_CACHE_MAX_ENTRIES = 1
FILE_CACHE_MAX_EVENTS = 400000

_FILE_CACHE = OrderedDict()
_FILE_CACHE_LOCK = threading.Lock()


class LogReader(object):
    """Collect all SSH login events in range from syslog files or journald."""

    def __init__(self, host, log_dir="/var/log", journal_timeout=30, now_fn=None):
        self.host = host
        self.log_dir = log_dir
        self.journal_timeout = max(1, int(journal_timeout))
        self.now_fn = now_fn or time.time

    # ------------------------------------------------------------------ API
    def collect(self, range_seconds):
        try:
            seconds = float(range_seconds)
        except (TypeError, ValueError):
            raise ValueError("range_seconds must be a number")
        if seconds <= 0:
            raise ValueError("range_seconds must be positive")
        now_ts = float(self.now_fn())
        since = now_ts - seconds
        until = now_ts

        file_res, file_notes = self._collect_files(since, until, now_ts)
        journal_res = None
        journal_notes = []
        if not (file_res and file_res["events"]):
            journal_res, journal_notes = self._collect_journal(since, until, now_ts)
            if journal_res is not None:
                if journal_res["events"] or file_res is None:
                    return self._finish(journal_res, since, until)

        if file_res is not None:
            self._add_notes(file_res["source"], file_notes)
            if not file_res["events"]:
                self._add_notes(file_res["source"], journal_notes)
            return self._finish(file_res, since, until)

        if journal_res is not None:
            self._add_notes(journal_res["source"], file_notes)
            return self._finish(journal_res, since, until)

        notes = []
        for note in list(file_notes) + list(journal_notes):
            if note and note not in notes:
                notes.append(note)
        if not notes:
            notes.append("未找到可读取的 SSH 登录日志")
        return {
            "events": [],
            "source": {
                "kind": "none", "available": False, "label": "未找到可读取的 SSH 日志",
                "files": [], "notes": notes,
                "lines_scanned": 0, "parse_errors": 0, "generated_at": int(now_ts),
            },
            "since": int(since),
            "until": int(until),
        }

    # ------------------------------------------------------------- utilities
    @staticmethod
    def _add_note(source, note):
        if note and note not in source["notes"]:
            source["notes"].append(note)

    def _add_notes(self, source, notes):
        for note in notes or []:
            self._add_note(source, note)

    @staticmethod
    def _finish(result, since, until):
        result["events"] = sorted(result["events"], key=lambda event: event.get("ts", 0), reverse=True)
        result["since"] = int(since)
        result["until"] = int(until)
        return result

    @staticmethod
    def _clean_error(value):
        text = value.decode("utf-8", "replace") if isinstance(value, bytes) else str(value or "")
        text = " ".join(text.split())
        return text[:180]

    # ------------------------------------------------------------ file source
    @staticmethod
    def _cache_key(log_dir, base, candidates, now_ts):
        parts = []
        for path in candidates:
            try:
                stat = os.stat(path)
            except OSError:
                return None
            parts.append((
                path, getattr(stat, "st_dev", 0), getattr(stat, "st_ino", 0),
                stat.st_size, stat.st_mtime_ns, getattr(stat, "st_ctime_ns", 0),
            ))
        return (os.path.abspath(log_dir), base, datetime.fromtimestamp(now_ts).year, tuple(parts))

    @staticmethod
    def _cache_get(key):
        if key is None:
            return None
        with _FILE_CACHE_LOCK:
            entry = _FILE_CACHE.get(key)
            if entry is not None:
                _FILE_CACHE.move_to_end(key)
            return entry

    @staticmethod
    def _cache_put(key, entry):
        if key is None or len(entry["events"]) > FILE_CACHE_MAX_EVENTS:
            return
        with _FILE_CACHE_LOCK:
            _FILE_CACHE[key] = entry
            _FILE_CACHE.move_to_end(key)
            while len(_FILE_CACHE) > FILE_CACHE_MAX_ENTRIES:
                _FILE_CACHE.popitem(last=False)

    def _discover_files(self):
        notes = []
        try:
            names = os.listdir(self.log_dir)
        except OSError as exc:
            return [], [], ["无法读取日志目录 %s：%s" % (self.log_dir, self._clean_error(exc))]
        try:
            entries = sorted(names)
        except Exception:
            entries = list(names)
        for base in ("auth.log", "secure"):
            rotations = []
            pattern = re.compile(r"^%s(?:\.\d+|-\d{8})(?:\.gz)?$" % re.escape(base))
            for name in entries:
                if name == base or not pattern.match(name):
                    continue
                full = os.path.join(self.log_dir, name)
                try:
                    if not os.path.isfile(full):
                        continue
                    mtime = os.path.getmtime(full)
                except OSError:
                    continue
                rotations.append((mtime, name, full))
            rotations.sort(key=lambda item: (item[0], item[1]), reverse=True)
            active = os.path.join(self.log_dir, base)
            try:
                active_exists = os.path.isfile(active)
            except OSError:
                active_exists = False
            if active_exists or rotations:
                candidates = ([active] if active_exists else []) + [item[2] for item in rotations]
                return base, candidates, notes
        return [], [], notes

    @staticmethod
    def _iter_plain_lines_reverse(path):
        """Yield every line of a plain file from newest to oldest without a size cap."""
        with open(path, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            position = handle.tell()
            buffer = b""
            while position > 0:
                step = min(READ_CHUNK, position)
                position -= step
                handle.seek(position)
                buffer = handle.read(step) + buffer
                parts = buffer.split(b"\n")
                buffer = parts[0]
                for line in reversed(parts[1:]):
                    yield line.rstrip(b"\r")
            if buffer:
                yield buffer.rstrip(b"\r")

    @staticmethod
    def _iter_gzip_lines_reverse(path):
        """Yield every line of a gzip file from newest to oldest without a size cap."""
        lines = []
        with gzip.open(path, "rb") as handle:
            for line in handle:
                lines.append(line.rstrip(b"\r\n"))
        for line in reversed(lines):
            yield line

    def _collect_files(self, since, until, now_ts):
        base, candidates, notes = self._discover_files()
        if not candidates:
            if not notes:
                notes = ["未找到 auth.log 或 secure 日志文件"]
            return None, notes

        cache_key = self._cache_key(self.log_dir, base, candidates, now_ts)
        cached = self._cache_get(cache_key)
        if cached is not None:
            all_events = cached["events"]
            files_read = list(cached["files_read"])
            scan_notes = list(cached["notes"])
            lines_scanned = cached["lines_scanned"]
            parse_errors = cached["parse_errors"]
        else:
            all_events = []
            files_read = []
            lines_scanned = 0
            parse_errors = 0
            upper_dt = datetime.fromtimestamp(now_ts)
            cacheable = True

            for path in candidates:
                name = os.path.basename(path)
                snapshot = (len(all_events), lines_scanned, parse_errors, upper_dt)
                try:
                    if path.lower().endswith(".gz"):
                        line_iter = self._iter_gzip_lines_reverse(path)
                    else:
                        line_iter = self._iter_plain_lines_reverse(path)
                    for line in line_iter:
                        raw = line.decode("utf-8", "replace")
                        if not raw.strip():
                            continue
                        lines_scanned += 1
                        if len(raw) > P.MAX_LINE:
                            if P.looks_like_auth_attempt(raw):
                                parse_errors += 1
                            continue
                        stripped = raw.lstrip()
                        if re.match(r"^\d{4}-\d{2}-\d{2}[T ]", stripped):
                            parsed = P.parse_iso_line(raw)
                            if parsed is None:
                                if P.looks_like_auth_attempt(raw):
                                    parse_errors += 1
                                continue
                            epoch, event, raw_copy = parsed
                            upper_dt = datetime.fromtimestamp(epoch)
                        else:
                            parsed = P.parse_syslog_line(raw, upper_dt)
                            if parsed is None:
                                if P.looks_like_auth_attempt(raw):
                                    parse_errors += 1
                                continue
                            dt, event, raw_copy = parsed
                            upper_dt = dt
                        event["raw"] = raw_copy
                        event["source"] = name
                        all_events.append(event)
                    files_read.append(name)
                except (OSError, EOFError, zlib.error) as exc:
                    # Roll back any partially parsed lines so a broken file never
                    # mixes partial data into the result.
                    del all_events[snapshot[0]:]
                    lines_scanned, parse_errors, upper_dt = snapshot[1], snapshot[2], snapshot[3]
                    notes.append("无法读取 %s：%s" % (name, self._clean_error(exc)))
                    cacheable = False
                    continue

            if not files_read:
                if not notes:
                    notes = ["没有可读取的 SSH 日志文件"]
                return None, notes

            all_events.sort(key=lambda event: event.get("ts", 0), reverse=True)
            scan_notes = list(notes)
            if cacheable:
                self._cache_put(cache_key, {
                    "events": all_events, "files_read": list(files_read), "notes": list(scan_notes),
                    "lines_scanned": lines_scanned, "parse_errors": parse_errors,
                })

        events = [
            event for event in all_events
            if since <= event.get("ts", 0) <= until + FUTURE_SKEW_SECONDS
        ]
        source = {
            "kind": "file", "available": True,
            "label": "系统日志文件（%s）" % base,
            "files": files_read, "notes": list(scan_notes),
            "lines_scanned": lines_scanned, "parse_errors": parse_errors,
            "generated_at": int(now_ts),
        }
        return {"events": events, "source": source}, scan_notes

    # --------------------------------------------------------- journal source
    def _collect_journal(self, since, until, now_ts):
        try:
            has_journalctl = bool(self.host.command_exists("journalctl"))
        except Exception:
            has_journalctl = False
        if not has_journalctl:
            return None, ["未找到 journalctl，无法读取 systemd journal"]
        argv = [
            "journalctl", "-t", "sshd", "-t", "sshd-session",
            "--since", "@%d" % int(since),
            "--no-pager", "-o", "short-iso", "-r",
        ]
        try:
            result = self.host.run(argv, timeout=self.journal_timeout)
        except Exception as exc:
            return None, ["journalctl 读取失败：%s" % self._clean_error(exc)]
        rc = getattr(result, "rc", getattr(result, "returncode", getattr(result, "return_code", 1)))
        stdout = getattr(result, "stdout", "") or ""
        stderr = getattr(result, "stderr", "") or ""
        if isinstance(stdout, bytes):
            stdout = stdout.decode("utf-8", "replace")
        if isinstance(stderr, bytes):
            stderr = stderr.decode("utf-8", "replace")
        if rc != 0:
            err_lines = [line.strip() for line in stderr.splitlines() if line.strip()]
            detail = err_lines[-1] if err_lines else "退出码 %s" % rc
            return None, ["journalctl 读取失败：%s" % self._clean_error(detail)]

        output_lines = []
        for line in stdout.splitlines():
            if not line.strip():
                continue
            if line.lstrip().startswith("--"):
                continue
            output_lines.append(line)
        if not output_lines and stderr.strip():
            return None, ["journald 不可用：%s" % self._clean_error(stderr)]

        events = []
        parse_errors = 0
        lines_scanned = 0
        for raw in output_lines:
            lines_scanned += 1
            parsed = P.parse_iso_line(raw)
            if parsed is None:
                if P.looks_like_auth_attempt(raw):
                    parse_errors += 1
                continue
            ts, event, raw_copy = parsed
            if ts < since or ts > until + FUTURE_SKEW_SECONDS:
                continue
            event["raw"] = raw_copy
            event["source"] = "journald"
            events.append(event)

        source = {
            "kind": "journal", "available": True,
            "label": "systemd journal（sshd）",
            "files": ["journald"], "notes": [],
            "lines_scanned": lines_scanned, "parse_errors": parse_errors,
            "generated_at": int(now_ts),
        }
        return {"events": events, "source": source}, []
