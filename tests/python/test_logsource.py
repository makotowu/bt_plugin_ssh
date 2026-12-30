# -*- coding: utf-8 -*-
import gzip
import os
import shutil
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from sshcenter import logparse as P
from sshcenter import logsource as LS
from sshcenter.logsource import LogReader


class Result(object):
    def __init__(self, rc=0, stdout="", stderr=""):
        self.rc = rc
        self.stdout = stdout
        self.stderr = stderr


class FakeHost(object):
    def __init__(self, journal=None, has_journal=True, raises=None):
        self.journal = journal or Result()
        self.has_journal = has_journal
        self.raises = raises
        self.calls = []

    def command_exists(self, name):
        return bool(self.has_journal and name == "journalctl")

    def run(self, argv, input_text=None, timeout=20):
        self.calls.append({"argv": list(argv), "timeout": timeout})
        if self.raises is not None:
            raise self.raises
        return self.journal


def accepted(user, ip="192.0.2.10", port=50000):
    return "Accepted password for %s from %s port %d ssh2" % (user, ip, port)


def failed(user, ip="198.51.100.7", port=40000, invalid=False):
    label = ("invalid user " if invalid else "") + user
    return "Failed password for %s from %s port %d ssh2" % (label, ip, port)


def syslog_line(dt, msg, prog="sshd[12]"):
    return dt.strftime("%b %d %H:%M:%S") + " host %s: %s" % (prog, msg)


class LogReaderTestCase(unittest.TestCase):
    def setUp(self):
        self.log_dir = tempfile.mkdtemp(prefix="sshcenter-logs-")
        self.now = int(datetime(2026, 12, 30, 12, 0, 0).timestamp())
        self.host = FakeHost(has_journal=False)
        with LS._FILE_CACHE_LOCK:
            LS._FILE_CACHE.clear()

    def tearDown(self):
        shutil.rmtree(self.log_dir, ignore_errors=True)

    def write(self, name, lines, mtime=None):
        path = os.path.join(self.log_dir, name)
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write("\n".join(lines) + ("\n" if lines else ""))
        if mtime is not None:
            os.utime(path, (mtime, mtime))
        return path

    def write_gz(self, name, lines, mtime=None):
        path = os.path.join(self.log_dir, name)
        with gzip.open(path, "wb") as handle:
            handle.write(("\n".join(lines) + "\n").encode("utf-8"))
        if mtime is not None:
            os.utime(path, (mtime, mtime))
        return path

    def reader(self, host=None, **kwargs):
        options = dict(log_dir=self.log_dir, now_fn=lambda: float(self.now))
        options.update(kwargs)
        return LogReader(host or self.host, **options)


class FileSourceTests(LogReaderTestCase):
    def test_reads_active_and_rotations_including_gz(self):
        self.write("auth.log", [
            syslog_line(datetime(2026, 12, 30, 11, 40, 0), failed("bob", port=41000)),
            syslog_line(datetime(2026, 12, 30, 11, 50, 0), accepted("alice", port=52222)),
        ])
        self.write("auth.log.1", [
            syslog_line(datetime(2026, 12, 30, 10, 0, 0), failed("admin", invalid=True)),
        ], mtime=self.now - 10)
        self.write_gz("auth.log.2.gz", [
            syslog_line(datetime(2026, 12, 29, 13, 0, 0), failed("root", port=42000)),
        ], mtime=self.now - 20)
        result = self.reader().collect(86400)
        self.assertEqual(result["since"], self.now - 86400)
        self.assertEqual(result["until"], self.now)
        source = result["source"]
        self.assertEqual(source["kind"], "file")
        self.assertTrue(source["available"])
        self.assertEqual(source["label"], "系统日志文件（auth.log）")
        self.assertEqual(source["files"], ["auth.log", "auth.log.1", "auth.log.2.gz"])
        self.assertNotIn("truncated", source)
        self.assertNotIn("truncation_reason", source)
        self.assertEqual(source["parse_errors"], 0)
        events = result["events"]
        self.assertEqual([e["user"] for e in events], ["alice", "bob", "admin", "root"])
        self.assertEqual([e["status"] for e in events], ["success", "failed", "failed", "failed"])
        self.assertTrue(events[2]["invalid_user"])
        self.assertEqual(events[0]["source"], "auth.log")
        self.assertEqual(events[3]["source"], "auth.log.2.gz")
        self.assertTrue(events[0]["raw"].startswith("Dec 30 11:50:00"))
        self.assertEqual(self.host.calls, [])

    def test_reads_all_rotations_beyond_six_files(self):
        self.write("auth.log", [syslog_line(datetime(2026, 12, 30, 11, 50, 0), accepted("u0"))])
        for index in range(1, 9):
            dt = datetime(2026, 12, 30, 11, 50, 0) - timedelta(minutes=index * 5)
            lines = [syslog_line(dt, failed("u%d" % index, port=41000 + index))]
            mtime = self.now - 100 - index
            if index % 2 == 0:
                self.write_gz("auth.log.%d.gz" % index, lines, mtime=mtime)
            else:
                self.write("auth.log.%d" % index, lines, mtime=mtime)
        result = self.reader().collect(86400)
        source = result["source"]
        self.assertEqual(len(source["files"]), 9)
        self.assertEqual(source["files"][0], "auth.log")
        self.assertEqual([event["user"] for event in result["events"]], ["u%d" % i for i in range(9)])
        self.assertNotIn("truncated", source)

    def test_reads_file_larger_than_old_byte_budget(self):
        old_line = syslog_line(datetime(2026, 12, 30, 10, 0, 0), accepted("oldest"))
        new_line = syslog_line(datetime(2026, 12, 30, 11, 59, 0), accepted("newest"))
        filler = "Dec 30 10:30:00 host cron[1]: " + ("x" * 2048) + "\n"
        path = os.path.join(self.log_dir, "auth.log")
        repeats = (17 * 1024 * 1024) // len(filler) + 1
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(old_line + "\n")
            for _ in range(repeats):
                handle.write(filler)
            handle.write(new_line + "\n")
        self.assertGreater(os.path.getsize(path), 16 * 1024 * 1024)
        result = self.reader().collect(86400)
        self.assertEqual([event["user"] for event in result["events"]], ["newest", "oldest"])

    def test_large_file_reads_every_line_across_chunks(self):
        total = 20050
        lines = []
        for index in range(total):
            dt = datetime(2026, 12, 30, 11, 59, 59) - timedelta(seconds=index)
            lines.append(syslog_line(dt, failed("u%05d" % index, port=40000 + index)))
        path = self.write("auth.log", lines)
        self.assertGreater(os.path.getsize(path), 64 * 1024 * 4)
        result = self.reader().collect(86400)
        events = result["events"]
        source = result["source"]
        self.assertEqual(len(events), total)
        self.assertEqual(source["lines_scanned"], total)
        self.assertEqual(events[0]["user"], "u00000")
        self.assertEqual(events[-1]["user"], "u20049")
        self.assertEqual(len(set(event["user"] for event in events)), total)
        self.assertNotIn("truncated", source)

    def test_year_rollover_between_file_lines(self):
        self.now = int(datetime(2026, 1, 1, 0, 5, 0).timestamp())
        self.write("auth.log", [
            syslog_line(datetime(2025, 12, 31, 23, 59, 59), accepted("root")),
            syslog_line(datetime(2026, 1, 1, 0, 0, 5), accepted("alice")),
        ])
        result = self.reader().collect(3600)
        events = result["events"]
        self.assertEqual([e["user"] for e in events], ["alice", "root"])
        self.assertTrue(P.format_local_time(events[0]["ts"]).startswith("2026-01-01 00:00:05"))
        self.assertTrue(P.format_local_time(events[1]["ts"]).startswith("2025-12-31 23:59:59"))

    def test_events_outside_range_are_filtered(self):
        self.write("auth.log", [
            syslog_line(datetime(2026, 12, 30, 8, 0, 0), accepted("old")),
            syslog_line(datetime(2026, 12, 30, 11, 50, 0), accepted("alice")),
        ])
        result = self.reader().collect(3600)
        self.assertEqual([e["user"] for e in result["events"]], ["alice"])
        self.assertNotIn("truncated", result["source"])

    def test_malformed_auth_line_counts_as_parse_error(self):
        self.write("auth.log", [
            "Dec 30 11:45:00 host sshd[5]: Accepted",
            "Dec 30 11:46:00 host sudo[5]: Accepted password for root from 192.0.2.1 port 22 ssh2",
            syslog_line(datetime(2026, 12, 30, 11, 50, 0), accepted("alice")),
        ])
        result = self.reader().collect(86400)
        self.assertEqual([e["user"] for e in result["events"]], ["alice"])
        self.assertEqual(result["source"]["parse_errors"], 1)
        self.assertGreaterEqual(result["source"]["lines_scanned"], 3)

    def test_file_without_events_uses_journal_when_it_has_events(self):
        self.write("auth.log", ["Dec 30 11:00:00 host cron[1]: session opened"])
        iso = datetime.fromtimestamp(self.now - 300).astimezone().strftime("%Y-%m-%dT%H:%M:%S%z")
        stdout = "%s host sshd[9]: %s\n" % (iso, accepted("journal-user"))
        self.host = FakeHost(journal=Result(rc=0, stdout=stdout, stderr=""), has_journal=True)
        result = self.reader().collect(86400)
        self.assertEqual(result["source"]["kind"], "journal")
        self.assertEqual([e["user"] for e in result["events"]], ["journal-user"])
        self.assertEqual(len(self.host.calls), 1)

    def test_file_without_events_and_no_journal_keeps_file_source(self):
        self.write("auth.log", ["Dec 30 11:00:00 host cron[1]: session opened"])
        result = self.reader().collect(86400)
        source = result["source"]
        self.assertEqual(source["kind"], "file")
        self.assertTrue(source["available"])
        self.assertEqual(source["files"], ["auth.log"])
        self.assertEqual(result["events"], [])
        self.assertTrue(any("journalctl" in note for note in source["notes"]))

    def test_no_source_available(self):
        result = self.reader().collect(86400)
        source = result["source"]
        self.assertEqual(source["kind"], "none")
        self.assertFalse(source["available"])
        self.assertEqual(result["events"], [])
        joined = " ".join(source["notes"])
        self.assertIn("auth.log", joined)
        self.assertIn("journalctl", joined)
        self.assertEqual(self.host.calls, [])

    def test_bad_gzip_is_not_fatal(self):
        self.write("auth.log", [syslog_line(datetime(2026, 12, 30, 11, 50, 0), accepted("alice"))])
        bad = os.path.join(self.log_dir, "auth.log.1.gz")
        with open(bad, "wb") as handle:
            handle.write(b"not a gzip stream")
        os.utime(bad, (self.now - 10, self.now - 10))
        result = self.reader().collect(86400)
        self.assertEqual([e["user"] for e in result["events"]], ["alice"])
        self.assertTrue(any("无法读取 auth.log.1.gz" in note for note in result["source"]["notes"]))

    def test_repeated_queries_reuse_snapshot_for_other_ranges(self):
        self.write("auth.log", [
            syslog_line(datetime(2026, 12, 30, 10, 0, 0), accepted("old")),
            syslog_line(datetime(2026, 12, 30, 11, 59, 0), accepted("new")),
        ])
        first = self.reader().collect(3600)
        self.assertEqual([event["user"] for event in first["events"]], ["new"])
        later = LogReader(self.host, log_dir=self.log_dir, now_fn=lambda: float(self.now + 30))
        with mock.patch.object(LogReader, "_iter_plain_lines_reverse",
                               side_effect=AssertionError("cache miss")):
            second = later.collect(86400)
        self.assertEqual([event["user"] for event in second["events"]], ["new", "old"])
        self.assertEqual(second["source"]["files"], ["auth.log"])
        self.assertEqual(second["until"], self.now + 30)
        self.assertEqual(second["source"]["generated_at"], self.now + 30)

    def test_snapshot_cache_invalidates_when_file_changes(self):
        self.write("auth.log", [syslog_line(datetime(2026, 12, 30, 11, 59, 0), accepted("alice"))])
        first = self.reader().collect(86400)
        self.assertEqual([event["user"] for event in first["events"]], ["alice"])
        self.write("auth.log", [
            syslog_line(datetime(2026, 12, 30, 11, 59, 0), accepted("alice")),
            syslog_line(datetime(2026, 12, 30, 11, 58, 0), accepted("bob")),
        ])
        second = self.reader().collect(86400)
        self.assertEqual([event["user"] for event in second["events"]], ["alice", "bob"])


class JournalSourceTests(LogReaderTestCase):
    def journal_line(self, ts, msg):
        iso = datetime.fromtimestamp(ts).astimezone().strftime("%Y-%m-%dT%H:%M:%S%z")
        return "%s host sshd[77]: %s" % (iso, msg)

    def test_journal_fallback_and_argv(self):
        lines = [
            self.journal_line(self.now - 60, accepted("alice")),
            self.journal_line(self.now - 120, failed("root")),
        ]
        self.host = FakeHost(journal=Result(rc=0, stdout="\n".join(lines) + "\n", stderr=""), has_journal=True)
        result = self.reader().collect(86400)
        source = result["source"]
        self.assertEqual(source["kind"], "journal")
        self.assertTrue(source["available"])
        self.assertEqual(source["files"], ["journald"])
        self.assertNotIn("truncated", source)
        self.assertEqual([e["user"] for e in result["events"]], ["alice", "root"])
        self.assertEqual(result["events"][0]["source"], "journald")
        self.assertEqual(len(self.host.calls), 1)
        argv = self.host.calls[0]["argv"]
        self.assertEqual(argv[0], "journalctl")
        for token in ("sshd", "sshd-session", "-r", "--no-pager", "short-iso"):
            self.assertIn(token, argv)
        self.assertNotIn("-n", argv)
        self.assertNotIn("20000", argv)
        self.assertIn("@%d" % (self.now - 86400), argv)
        self.assertEqual(self.host.calls[0]["timeout"], 30)

    def test_journal_returns_more_than_old_limit_rows(self):
        total = 20050
        lines = [
            self.journal_line(self.now - 60 - index, accepted("j%05d" % index))
            for index in range(total)
        ]
        self.host = FakeHost(journal=Result(rc=0, stdout="\n".join(lines) + "\n", stderr=""), has_journal=True)
        result = self.reader().collect(86400)
        source = result["source"]
        self.assertEqual(len(result["events"]), total)
        self.assertEqual(len(set(event["user"] for event in result["events"])), total)
        self.assertNotIn("truncated", source)
        argv = self.host.calls[0]["argv"]
        self.assertNotIn("-n", argv)
        self.assertNotIn("20000", argv)

    def test_journal_filtering_old_and_future(self):
        lines = [
            self.journal_line(self.now + 3600, accepted("future")),
            self.journal_line(self.now - 60, accepted("alice")),
            self.journal_line(self.now - 90000, accepted("old")),
        ]
        self.host = FakeHost(journal=Result(rc=0, stdout="\n".join(lines) + "\n", stderr=""), has_journal=True)
        result = self.reader().collect(86400)
        self.assertEqual([e["user"] for e in result["events"]], ["alice"])

    def test_journal_error_reports_none(self):
        self.host = FakeHost(journal=Result(rc=1, stdout="", stderr="No journal files were found.\n"), has_journal=True)
        result = self.reader().collect(86400)
        source = result["source"]
        self.assertEqual(source["kind"], "none")
        self.assertFalse(source["available"])
        joined = " ".join(source["notes"])
        self.assertIn("journalctl 读取失败", joined)
        self.assertIn("No journal files were found", joined)

    def test_journal_run_exception_is_reported(self):
        self.host = FakeHost(has_journal=True, raises=OSError("timeout"))
        result = self.reader().collect(86400)
        source = result["source"]
        self.assertEqual(source["kind"], "none")
        self.assertIn("journalctl 读取失败", " ".join(source["notes"]))

    def test_journal_empty_is_available_with_no_events(self):
        self.host = FakeHost(journal=Result(rc=0, stdout="", stderr=""), has_journal=True)
        result = self.reader().collect(3600)
        self.assertEqual(result["source"]["kind"], "journal")
        self.assertTrue(result["source"]["available"])
        self.assertEqual(result["events"], [])

    def test_invalid_range_raises(self):
        with self.assertRaises(ValueError):
            self.reader().collect(0)
        with self.assertRaises(ValueError):
            self.reader().collect("nope")


if __name__ == "__main__":
    unittest.main()
