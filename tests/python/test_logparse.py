# -*- coding: utf-8 -*-
import calendar
import csv
import io
import os
import sys
import unittest
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from sshcenter import logparse as P

FP = "SHA256:AbCdEf0123456789+/abcdefghijklmnopqrstuvw"


class ParseMessageTests(unittest.TestCase):
    def test_accepted_publickey_with_fingerprint(self):
        msg = ("Accepted publickey for alice from 203.0.113.5 port 52222 ssh2: "
               "ED25519 " + FP)
        event = P.parse_message(msg)
        self.assertEqual(event["status"], "success")
        self.assertEqual(event["user"], "alice")
        self.assertEqual(event["ip"], "203.0.113.5")
        self.assertEqual(event["port"], 52222)
        self.assertEqual(event["auth"], "publickey")
        self.assertFalse(event["invalid_user"])
        self.assertEqual(event["repeat"], 1)
        self.assertEqual(event["fingerprint"], FP)

    def test_accepted_password_variants(self):
        for method in ("password", "keyboard-interactive/pam", "gssapi-with-mic"):
            msg = "Accepted %s for bob from 198.51.100.9 port 2222 ssh2" % method
            event = P.parse_message(msg)
            self.assertEqual(event["status"], "success")
            self.assertEqual(event["auth"], method)
            self.assertEqual(event["fingerprint"], "")

    def test_failed_invalid_user_ipv6(self):
        msg = "Failed password for invalid user mallory from 2001:db8::5 port 4242 ssh2"
        event = P.parse_message(msg)
        self.assertEqual(event["status"], "failed")
        self.assertEqual(event["user"], "mallory")
        self.assertEqual(event["ip"], "2001:db8::5")
        self.assertTrue(event["invalid_user"])
        self.assertEqual(event["port"], 4242)
        self.assertEqual(event["auth"], "password")

    def test_failed_publickey_valid_user(self):
        event = P.parse_message("Failed publickey for alice from 192.0.2.10 port 22 ssh2")
        self.assertEqual(event["status"], "failed")
        self.assertFalse(event["invalid_user"])
        self.assertEqual(event["auth"], "publickey")
        self.assertIsNone(P.parse_message("Failed publickey for alice from 192.0.2.10 port 99999 ssh2"))

    def test_repeated_message_is_one_event_with_count(self):
        inner = "Failed password for invalid user admin from 198.51.100.7 port 40000 ssh2"
        event = P.parse_message("message repeated 3 times: [ %s]" % inner)
        self.assertEqual(event["status"], "failed")
        self.assertEqual(event["repeat"], 3)
        self.assertTrue(event["invalid_user"])
        self.assertEqual(event["user"], "admin")
        nested = "message repeated 2 times: [ message repeated 4 times: [ %s] ]" % inner
        self.assertEqual(P.parse_message(nested)["repeat"], 8)

    def test_non_auth_messages_are_ignored(self):
        ignored = [
            "Connection closed by authenticating user root 203.0.113.5 port 5522 [preauth]",
            "pam_unix(sshd:auth): authentication failure; logname= uid=0 euid=0",
            "server listening on 0.0.0.0 port 22.",
            "Received disconnect from 203.0.113.5 port 50000:11: Bye Bye [preauth]",
            "Accepted",
            "",
        ]
        for msg in ignored:
            self.assertIsNone(P.parse_message(msg), msg)


class TimeParsingTests(unittest.TestCase):
    def test_syslog_year_and_rollover(self):
        upper = datetime(2027, 1, 1, 0, 0, 5)
        parsed = P.parse_syslog_line(
            "Dec 31 23:59:59 host sshd[12]: Accepted password for alice from 192.0.2.1 port 50000 ssh2",
            upper)
        self.assertIsNotNone(parsed)
        dt, event, raw = parsed
        self.assertEqual(dt, datetime(2026, 12, 31, 23, 59, 59))
        self.assertEqual(event["ts"], datetime(2026, 12, 31, 23, 59, 59).timestamp())
        self.assertTrue(raw.startswith("Dec 31 23:59:59"))

        upper2 = datetime(2026, 12, 30, 12, 0, 0)
        dt2, event2, _ = P.parse_syslog_line(
            "Dec 30 11:59:00 host sshd[12]: Accepted password for alice from 192.0.2.1 port 22 ssh2",
            upper2)
        self.assertEqual(dt2.year, 2026)
        self.assertEqual(event2["user"], "alice")

    def test_leap_day(self):
        parsed = P.parse_syslog_line(
            "Feb 29 23:00:00 host sshd[12]: Accepted password for alice from 192.0.2.1 port 22 ssh2",
            datetime(2025, 3, 1, 0, 0, 0))
        self.assertIsNotNone(parsed)
        self.assertEqual(parsed[0], datetime(2024, 2, 29, 23, 0, 0))
        self.assertIsNone(P.parse_syslog_line(
            "Feb 30 10:00:00 host sshd[12]: Accepted password for alice from 192.0.2.1 port 22 ssh2",
            datetime(2025, 3, 1, 0, 0, 0)))

    def test_only_sshd_programs(self):
        line = "Dec 30 10:00:00 host %s[7]: Accepted password for alice from 192.0.2.1 port 22 ssh2"
        self.assertIsNone(P.parse_syslog_line(line % "sudo", datetime(2026, 12, 30, 12, 0, 0)))
        self.assertIsNotNone(P.parse_syslog_line(line % "sshd-session", datetime(2026, 12, 30, 12, 0, 0)))
        self.assertIsNotNone(P.parse_syslog_line(line % "/usr/sbin/sshd", datetime(2026, 12, 30, 12, 0, 0)))

    def test_iso_offset_and_utc(self):
        line = ("2026-12-30T10:00:00+0800 host sshd[4]: Accepted publickey for alice "
                "from 2001:db8::1 port 2222 ssh2: ED25519 " + FP)
        parsed = P.parse_iso_line(line)
        self.assertIsNotNone(parsed)
        epoch, event, raw = parsed
        expected = calendar.timegm((2026, 12, 30, 2, 0, 0))
        self.assertAlmostEqual(epoch, expected, places=3)
        self.assertEqual(event["ip"], "2001:db8::1")
        self.assertEqual(event["fingerprint"], FP)
        parsed_z = P.parse_iso_line(
            "2026-12-30T02:00:00Z host sshd[4]: Failed password for bob from 198.51.100.3 port 22 ssh2")
        self.assertAlmostEqual(parsed_z[0], expected, places=3)
        self.assertEqual(parsed_z[1]["status"], "failed")

    def test_iso_fraction_and_invalid(self):
        self.assertAlmostEqual(P.parse_iso_timestamp("2026-12-30T02:00:00.123456Z"),
                               calendar.timegm((2026, 12, 30, 2, 0, 0)) + 0.123456, places=5)
        self.assertIsNone(P.parse_iso_timestamp("2026-13-40T25:61:61Z"))
        self.assertIsNone(P.parse_iso_line("not a log line"))
        self.assertIsNone(P.parse_iso_line(
            "2026-12-30T02:00:00Z host cron[4]: Accepted password for alice from 192.0.2.1 port 22 ssh2"))


class FilterAndStatsTests(unittest.TestCase):
    def setUp(self):
        self.events = [
            {"ts": 100, "status": "failed", "user": "root", "ip": "198.51.100.7", "auth": "password",
             "repeat": 3, "invalid_user": False, "raw": "Failed password for root from 198.51.100.7"},
            {"ts": 99, "status": "success", "user": "alice", "ip": "203.0.113.5", "auth": "publickey",
             "repeat": 1, "invalid_user": False, "raw": "Accepted publickey for alice from 203.0.113.5"},
            {"ts": 98, "status": "failed", "user": "admin", "ip": "198.51.100.7", "auth": "password",
             "repeat": 2, "invalid_user": True, "raw": "Failed password for invalid user admin from 198.51.100.7"},
            {"ts": 97, "status": "failed", "user": "bob", "ip": "203.0.113.9", "auth": "publickey",
             "repeat": 1, "invalid_user": False, "raw": "Failed publickey for bob from 203.0.113.9"},
        ]

    def test_exact_and_literal_filters(self):
        self.assertEqual(len(P.apply_filters(self.events, user="root")), 1)
        self.assertEqual(len(P.apply_filters(self.events, user="roo")), 0)
        self.assertEqual(len(P.apply_filters(self.events, ip="198.51.100.7")), 2)
        self.assertEqual(len(P.apply_filters(self.events, keyword="ALICE")), 1)
        self.assertEqual(len(P.apply_filters(self.events, keyword="failed password")), 2)
        self.assertEqual(len(P.apply_filters(self.events, keyword=".*")), 0)
        self.assertEqual(len(P.apply_filters(self.events, user="bob", ip="203.0.113.9")), 1)

    def test_slice_page_validation(self):
        events = list(range(55))
        page = P.slice_page(events, 2, 20)
        self.assertEqual(page["items"], list(range(20, 40)))
        self.assertEqual(page["total"], 55)
        self.assertEqual(P.slice_page(events, 0, 9999)["page"], 1)
        self.assertEqual(P.slice_page(events, 1, 9999)["page_size"], 200)
        self.assertEqual(P.slice_page(events, 99, 20)["items"], [])

    def test_summarize_counts_repeated_attempts(self):
        stats = P.summarize(self.events)
        self.assertEqual(stats, {"success_attempts": 1, "failed_attempts": 6, "total_attempts": 7})

    def test_top_failed_only_failed_with_repeat_weight(self):
        top_ips = P.top_failed(self.events, "ip", limit=2)
        self.assertEqual(top_ips[0], {"ip": "198.51.100.7", "count": 5})
        self.assertEqual(top_ips[1], {"ip": "203.0.113.9", "count": 1})
        self.assertEqual(P.top_failed(self.events, "user", limit=1), [{"user": "root", "count": 3}])
        with self.assertRaises(ValueError):
            P.top_failed(self.events, "auth")


class CsvTests(unittest.TestCase):
    def test_csv_cleanup_and_formula_injection(self):
        events = [
            {"ts": 1767000000, "status": "failed", "user": "=SUM(A1:A2)", "ip": "198.51.100.7",
             "port": 22, "auth": "password", "repeat": 2, "invalid_user": True,
             "fingerprint": "", "raw": "Failed password\r\n\x1b[31mfor \u0001evil"},
            {"ts": 1766999999, "status": "success", "user": "alice", "ip": "+1.2.3.4",
             "port": 22, "auth": "publickey", "repeat": 1, "invalid_user": False,
             "fingerprint": "SHA256:x", "raw": "Accepted publickey for alice",
             "time": "2026-12-30 09:59:59"},
        ]
        text = P.to_csv(events, time_formatter=lambda ts: "T%d" % ts)
        self.assertFalse(text.startswith("\ufeff"))
        rows = list(csv.reader(io.StringIO(text)))
        self.assertEqual(rows[0], ["时间", "结果", "账号", "来源 IP", "端口", "认证方式",
                                   "非法用户", "重复次数", "公钥指纹", "原始信息"])
        self.assertEqual(rows[1][0], "T1767000000")
        self.assertEqual(rows[1][1], "失败")
        self.assertTrue(rows[1][2].startswith("'="))
        self.assertTrue(rows[2][3].startswith("'+"))
        self.assertEqual(rows[1][6], "是")
        self.assertEqual(rows[1][7], "2")
        self.assertNotIn("\r", rows[1][9])
        self.assertNotIn("\n", rows[1][9])
        self.assertNotIn("\x1b", rows[1][9])
        self.assertEqual(rows[2][0], "2026-12-30 09:59:59")
        self.assertEqual(rows[2][1], "成功")
        for row in rows[1:]:
            self.assertEqual(len(row), 10)

    def test_empty_events_has_header_only(self):
        rows = list(csv.reader(io.StringIO(P.to_csv([]))))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0][0], "时间")


if __name__ == "__main__":
    unittest.main()
