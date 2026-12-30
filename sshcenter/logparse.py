# -*- coding: utf-8 -*-
"""Pure helpers for OpenSSH authentication log events.

This module must stay free of filesystem, subprocess and SQLite access so it can
be reused and tested on any platform (including Windows).
"""

import csv
import io
import re
import time
from datetime import datetime, timedelta, timezone

MONTHS = {
    "Jan": 1, "Feb": 2, "Mar": 3, "Apr": 4, "May": 5, "Jun": 6,
    "Jul": 7, "Aug": 8, "Sep": 9, "Oct": 10, "Nov": 11, "Dec": 12,
}

PROGRAM_NAMES = ("sshd", "sshd-session")
MAX_LINE = 16384
MAX_REPEAT = 1000000
YEAR_SKEW = timedelta(seconds=120)

_PROGRAM = r"(?P<prog>[A-Za-z0-9_./-]+?)(?:\[(?P<pid>\d+)\])?"
_SYSLOG_RE = re.compile(
    r"^(?P<mon>[A-Z][a-z]{2})\s+(?P<day>\d{1,2})\s+(?P<hour>\d{2}):(?P<minute>\d{2}):(?P<second>\d{2})"
    r"\s+(?P<host>\S+)\s+" + _PROGRAM + r":\s?(?P<msg>.*)$"
)
_ISO_RE = re.compile(
    r"^(?P<ts>\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)"
    r"\s+(?P<host>\S+)\s+" + _PROGRAM + r":\s?(?P<msg>.*)$"
)
_ISO_TS_RE = re.compile(
    r"^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$"
)
_REPEAT_RE = re.compile(r"^message repeated (\d+) times: \[(.*)\]\s*$", re.S)
_ACCEPTED_RE = re.compile(
    r"^Accepted\s+(\S+)\s+for\s+(\S+)\s+from\s+(\S+)\s+port\s+(\d+)(?:\s+ssh2)?(?::\s*(.*))?$"
)
_FAILED_RE = re.compile(
    r"^Failed\s+(\S+)\s+for\s+(?:(invalid user)\s+)?(\S+)\s+from\s+(\S+)\s+port\s+(\d+)(?:\s+.*)?$"
)
_FINGERPRINT_RE = re.compile(r"(SHA256:[A-Za-z0-9+/]+={0,2})")


def _strip_line(line):
    if line is None:
        return ""
    if isinstance(line, str):
        return line.rstrip("\r\n")
    if isinstance(line, bytes):
        return line.decode("utf-8", "replace").rstrip("\r\n")
    return str(line).rstrip("\r\n")


def _base_event(status, user, ip, port, auth, invalid_user, repeat, fingerprint):
    return {
        "status": status,
        "user": user,
        "ip": ip,
        "port": port,
        "auth": auth,
        "invalid_user": bool(invalid_user),
        "repeat": repeat,
        "fingerprint": fingerprint or "",
    }


def parse_message(message):
    """Parse the text after ``sshd[pid]:``.

    Only authentication results are events. Connection close, PAM helper and
    other sshd lines intentionally return ``None``.
    """
    if message is None:
        return None
    if isinstance(message, bytes):
        message = message.decode("utf-8", "replace")
    text = str(message).strip()
    if not text:
        return None

    repeat = 1
    # rsyslog collapses identical lines. Unwrap one or two layers, never loop
    # forever on malicious input.
    for _ in range(3):
        m = _REPEAT_RE.match(text)
        if not m:
            break
        try:
            n = int(m.group(1))
        except (TypeError, ValueError):
            n = 1
        repeat = min(MAX_REPEAT, repeat * max(1, n))
        text = m.group(2).strip()

    head = text[:9]
    if head.startswith("Accepted"):
        m = _ACCEPTED_RE.match(text)
        if not m:
            return None
        auth, user, ip, port_s, trailing = m.groups()
        try:
            port = int(port_s)
        except (TypeError, ValueError):
            return None
        if port < 0 or port > 65535:
            return None
        fp = ""
        if trailing:
            fm = _FINGERPRINT_RE.search(trailing)
            if fm:
                fp = fm.group(1)
        return _base_event("success", user, ip, port, auth, False, repeat, fp)

    if head.startswith("Failed"):
        m = _FAILED_RE.match(text)
        if not m:
            return None
        auth, invalid_marker, user, ip, port_s = m.groups()
        try:
            port = int(port_s)
        except (TypeError, ValueError):
            return None
        if port < 0 or port > 65535:
            return None
        return _base_event("failed", user, ip, port, auth, bool(invalid_marker), repeat, "")
    return None


def _program_ok(prog):
    if not prog:
        return False
    if prog in PROGRAM_NAMES:
        return True
    return prog.rsplit("/", 1)[-1].lower() in PROGRAM_NAMES


def _naive_local(dt):
    if dt.tzinfo is not None:
        return dt.astimezone().replace(tzinfo=None)
    return dt


def _infer_year(month, day, hour, minute, second, upper_dt):
    upper = upper_dt if upper_dt.tzinfo is None else _naive_local(upper_dt)
    for year in (upper.year, upper.year - 1):
        try:
            candidate = datetime(year, month, day, hour, minute, second)
        except ValueError:
            continue
        if candidate <= upper + YEAR_SKEW:
            return candidate
    return None


def _epoch_from_local(dt):
    return time.mktime(dt.timetuple()) + dt.microsecond / 1000000.0


def parse_syslog_line(line, upper_dt):
    """Parse one RFC3164 syslog line without a year in its timestamp.

    ``upper_dt`` is the timestamp of the next newer record (or "now" for the
    newest line). The newest valid year not later than that reference is used,
    which handles Dec -> Jan rollover and Feb 29.
    Returns ``(naive_local_dt, event, raw)`` or ``None``.
    """
    raw = _strip_line(line)
    if not raw or len(raw) > MAX_LINE:
        return None
    if "sshd" not in raw:
        return None
    m = _SYSLOG_RE.match(raw)
    if not m:
        return None
    if not _program_ok(m.group("prog")):
        return None
    mon = MONTHS.get(m.group("mon"))
    if not mon:
        return None
    try:
        day = int(m.group("day"))
        hour = int(m.group("hour"))
        minute = int(m.group("minute"))
        second = int(m.group("second"))
    except (TypeError, ValueError):
        return None
    if upper_dt is None:
        upper_dt = datetime.now()
    dt = _infer_year(mon, day, hour, minute, second, upper_dt)
    if dt is None:
        return None
    event = parse_message(m.group("msg"))
    if event is None:
        return None
    event["ts"] = _epoch_from_local(dt)
    return dt, event, raw


def parse_iso_timestamp(ts_text):
    """Parse the subset of ISO 8601 used by ``journalctl -o short-iso``.

    Python 3.7 does not accept a trailing ``Z`` or ``+0800`` in
    ``datetime.fromisoformat``, so handle those forms explicitly.
    Returns an epoch float or ``None``.
    """
    if not ts_text:
        return None
    m = _ISO_TS_RE.match(str(ts_text).strip())
    if not m:
        return None
    year, month, day, hour, minute, second, frac, tz_text = m.groups()
    try:
        y, mo, d, h, mi, s = (int(year), int(month), int(day), int(hour), int(minute), int(second))
        micro = int((frac or "0")[:6].ljust(6, "0"))
        base = datetime(y, mo, d, h, mi, s, micro)
    except (TypeError, ValueError):
        return None
    if tz_text:
        if tz_text == "Z":
            return base.replace(tzinfo=timezone.utc).timestamp()
        sign = 1 if tz_text[0] == "+" else -1
        digits = tz_text[1:].replace(":", "")
        try:
            off_h = int(digits[:2])
            off_m = int(digits[2:4])
        except (TypeError, ValueError):
            return None
        if off_h > 23 or off_m > 59:
            return None
        tz = timezone(sign * timedelta(hours=off_h, minutes=off_m))
        return base.replace(tzinfo=tz).timestamp()
    return _epoch_from_local(base)


def parse_iso_line(line):
    """Parse a syslog/journal line with an ISO 8601 timestamp.

    Returns ``(epoch, event, raw)`` or ``None``.
    """
    raw = _strip_line(line)
    if not raw or len(raw) > MAX_LINE:
        return None
    if "sshd" not in raw:
        return None
    m = _ISO_RE.match(raw)
    if not m:
        return None
    if not _program_ok(m.group("prog")):
        return None
    epoch = parse_iso_timestamp(m.group("ts"))
    if epoch is None:
        return None
    event = parse_message(m.group("msg"))
    if event is None:
        return None
    event["ts"] = epoch
    return epoch, event, raw


def looks_like_auth_attempt(line):
    text = line.decode("utf-8", "replace") if isinstance(line, bytes) else str(line or "")
    return ("Accepted " in text) or ("Failed " in text) or ("message repeated " in text)


def format_local_time(ts):
    return datetime.fromtimestamp(float(ts)).strftime("%Y-%m-%d %H:%M:%S")


def apply_filters(events, user="", ip="", keyword=""):
    """Exact user/IP match plus a literal, case-insensitive keyword match."""
    user = (user or "").strip()
    ip = (ip or "").strip()
    needle = (keyword or "").strip().lower()
    result = []
    for event in events or []:
        if user and event.get("user") != user:
            continue
        if ip and event.get("ip") != ip:
            continue
        if needle:
            haystack = " ".join([
                str(event.get("raw") or ""), str(event.get("user") or ""),
                str(event.get("ip") or ""), str(event.get("auth") or ""),
            ]).lower()
            if needle not in haystack:
                continue
        result.append(event)
    return result


def slice_page(events, page=1, page_size=50):
    """Return a stable page slice as a dict (input order is preserved)."""
    events = list(events or [])
    try:
        page = int(page)
    except (TypeError, ValueError):
        page = 1
    try:
        page_size = int(page_size)
    except (TypeError, ValueError):
        page_size = 50
    if page < 1:
        page = 1
    page_size = max(1, min(200, page_size))
    total = len(events)
    start = (page - 1) * page_size
    items = events[start:start + page_size]
    return {"items": items, "total": total, "page": page, "page_size": page_size}


def _repeat_of(event):
    try:
        n = int(event.get("repeat", 1))
    except (TypeError, ValueError):
        n = 1
    return max(1, min(MAX_REPEAT, n))


def summarize(events):
    success = 0
    failed = 0
    for event in events or []:
        weight = _repeat_of(event)
        if event.get("status") == "success":
            success += weight
        elif event.get("status") == "failed":
            failed += weight
    return {
        "success_attempts": success,
        "failed_attempts": failed,
        "total_attempts": success + failed,
    }


def top_failed(events, field="ip", limit=5):
    """Most frequent failed-attempt sources/users, repeated counts included."""
    if field not in ("ip", "user"):
        raise ValueError("field must be ip or user")
    try:
        limit = int(limit)
    except (TypeError, ValueError):
        limit = 5
    limit = max(1, min(50, limit))
    counts = {}
    for event in events or []:
        if event.get("status") != "failed":
            continue
        value = (event.get(field) or "").strip()
        if not value:
            continue
        counts[value] = counts.get(value, 0) + _repeat_of(event)
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return [{field: value, "count": count} for value, count in ordered[:limit]]


def _clean_cell(value):
    if value is None:
        return ""
    text = str(value)
    text = text.replace("\r\n", " ").replace("\r", " ").replace("\n", " ").replace("\t", " ")
    text = "".join(ch for ch in text if ord(ch) >= 32 and ord(ch) != 127)
    return text


def _csv_safe(value):
    text = _clean_cell(value)
    # Spreadsheet formula injection: prefix any cell whose first non-space
    # character could start a formula.
    if text.lstrip(" ")[:1] in ("=", "+", "-", "@"):
        text = "'" + text
    return text


CSV_HEADERS = ["时间", "结果", "账号", "来源 IP", "端口", "认证方式", "非法用户", "重复次数", "公钥指纹", "原始信息"]


def to_csv(events, time_formatter=None):
    """Render events as CSV text (without BOM) safe for spreadsheet import."""
    if time_formatter is None:
        time_formatter = format_local_time
    sink = io.StringIO(newline="")
    writer = csv.writer(sink, lineterminator="\r\n")
    writer.writerow(CSV_HEADERS)
    for event in events or []:
        status = event.get("status")
        time_text = event.get("time")
        if not time_text:
            try:
                time_text = time_formatter(event.get("ts"))
            except Exception:
                time_text = ""
        row = [
            time_text,
            "成功" if status == "success" else ("失败" if status == "failed" else status),
            event.get("user", ""),
            event.get("ip", ""),
            event.get("port", ""),
            event.get("auth", ""),
            "是" if event.get("invalid_user") else "",
            str(_repeat_of(event)),
            event.get("fingerprint", ""),
            event.get("raw", ""),
        ]
        writer.writerow([_csv_safe(cell) for cell in row])
    return sink.getvalue()
