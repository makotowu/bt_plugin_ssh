# -*- coding: utf-8 -*-
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN_DIR = os.path.dirname(os.path.dirname(HERE))
if PLUGIN_DIR not in sys.path:
    sys.path.insert(0, PLUGIN_DIR)
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from fakehost import FakeHost
from sshcenter.errors import AppError
from sshcenter.paths import Paths
from sshcenter.service import Service
from sshcenter.store import Store

NOW = 1700000000.0


def source_meta(available=True, notes=None):
    return {
        "kind": "file" if available else "none",
        "available": available,
        "label": "系统日志文件（auth.log）" if available else "未找到可读取的 SSH 日志",
        "files": ["auth.log"] if available else [],
        "notes": list(notes or ([] if available else ["未找到可读取的 SSH 登录日志"])),
        "lines_scanned": 5 if available else 0,
        "parse_errors": 0,
        "generated_at": int(NOW),
    }


class FakeReader(object):
    def __init__(self, events, available=True):
        self.base_events = [dict(item) for item in events]
        self.available = available
        self.calls = []

    def collect(self, range_seconds):
        self.calls.append(range_seconds)
        if not self.available:
            events = []
        else:
            since = NOW - float(range_seconds)
            events = [item for item in self.base_events if item.get("ts", 0) >= since]
        return {
            "events": events,
            "source": source_meta(self.available),
            "since": int(NOW - range_seconds),
            "until": int(NOW),
        }


class LogServiceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.host = FakeHost()
        self.host._now = NOW
        self.paths = Paths(plugin_dir=PLUGIN_DIR, data_dir=os.path.join(self.tmp.name, "data"))
        self.paths.ensure()
        self.store = Store(self.paths)
        self.events = [
            {"ts": NOW - 10, "status": "success", "user": "alice", "ip": "203.0.113.5", "port": 52222,
             "auth": "publickey", "invalid_user": False, "repeat": 1, "fingerprint": "SHA256:abc",
             "raw": "Accepted publickey for alice from 203.0.113.5 port 52222", "source": "auth.log"},
            {"ts": NOW - 20, "status": "failed", "user": "root", "ip": "198.51.100.9", "port": 40000,
             "auth": "password", "invalid_user": False, "repeat": 3, "fingerprint": "",
             "raw": "Failed password for root from 198.51.100.9 port 40000", "source": "auth.log"},
            {"ts": NOW - 30, "status": "failed", "user": "admin", "ip": "2001:0db8::5", "port": 40001,
             "auth": "password", "invalid_user": True, "repeat": 1, "fingerprint": "",
             "raw": "Failed password for invalid user admin from 2001:db8::5 port 40001", "source": "auth.log"},
            {"ts": NOW - 40, "status": "success", "user": "root", "ip": "198.51.100.9", "port": 40002,
             "auth": "password", "invalid_user": False, "repeat": 1, "fingerprint": "",
             "raw": "Accepted password for root from 198.51.100.9 port 40002", "source": "auth.log"},
            {"ts": NOW - 50, "status": "failed", "user": "root", "ip": "198.51.100.9", "port": 40003,
             "auth": "password", "invalid_user": False, "repeat": 1, "fingerprint": "",
             "raw": "Failed password for root from 198.51.100.9 port 40003", "source": "auth.log"},
        ]
        self.reader = FakeReader(self.events)
        self.service = Service(self.host, self.paths, self.store, log_reader_factory=lambda host: self.reader)

    def ok(self, op, params=None):
        return self.service.handle(op, params or {}, "admin", "192.0.2.10")

    def err(self, op, params=None, code=None):
        with self.assertRaises(AppError) as ctx:
            self.ok(op, params or {})
        if code is not None:
            self.assertEqual(ctx.exception.code, code, ctx.exception.message)
        return ctx.exception

    def test_query_stats_top_and_status_semantics(self):
        result = self.ok("logs.query", {})
        self.assertEqual(result["total_rows"], 5)
        self.assertEqual(result["stats"], {"success_attempts": 2, "failed_attempts": 5, "total_attempts": 7})
        self.assertEqual(result["top_ips"], [{"ip": "198.51.100.9", "count": 4}, {"ip": "2001:db8::5", "count": 1}])
        self.assertEqual(result["top_users"], [{"user": "root", "count": 4}, {"user": "admin", "count": 1}])
        self.assertEqual(result["window"]["label"], "最近 24 小时")
        self.assertEqual(result["window"]["timezone"], "UTC")
        self.assertEqual(self.reader.calls[-1], 86400)
        self.assertEqual(result["items"][0]["user"], "alice")
        self.assertEqual(result["items"][0]["status"], "success")
        self.assertTrue(result["items"][0]["time"])
        self.assertEqual(result["items"][1]["repeat"], 3)
        self.assertTrue(result["source"]["available"])
        failed = self.ok("logs.query", {"status": "failed"})
        self.assertEqual(failed["total_rows"], 3)
        self.assertEqual(failed["stats"], {"success_attempts": 2, "failed_attempts": 5, "total_attempts": 7})
        self.assertTrue(all(item["status"] == "failed" for item in failed["items"]))

    def test_filters_user_ip_keyword_and_range(self):
        by_user = self.ok("logs.query", {"user": "root", "status": "failed"})
        self.assertEqual(by_user["total_rows"], 2)
        self.assertEqual(by_user["stats"], {"success_attempts": 1, "failed_attempts": 4, "total_attempts": 5})
        by_ip = self.ok("logs.query", {"ip": "2001:0db8::5"})
        self.assertEqual(by_ip["total_rows"], 1)
        self.assertEqual(by_ip["items"][0]["user"], "admin")
        self.assertTrue(by_ip["items"][0]["invalid_user"])
        by_keyword = self.ok("logs.query", {"keyword": "INVALID user"})
        self.assertEqual(by_keyword["total_rows"], 1)
        self.assertEqual(by_keyword["stats"]["failed_attempts"], 1)
        self.ok("logs.query", {"range": "1h"})
        self.assertEqual(self.reader.calls[-1], 3600)
        self.ok("logs.query", {"range": "7d"})
        self.assertEqual(self.reader.calls[-1], 7 * 86400)

    def test_pagination_and_invalid_filters(self):
        page1 = self.ok("logs.query", {"page": 1, "page_size": 20})
        self.assertEqual(len(page1["items"]), 5)
        page2 = self.ok("logs.query", {"page": 2, "page_size": 20})
        self.assertEqual(page2["items"], [])
        self.assertEqual(page2["total_rows"], 5)
        self.err("logs.query", {"page_size": 30}, "VALIDATION_ERROR")
        self.err("logs.query", {"page": 0}, "VALIDATION_ERROR")
        self.err("logs.query", {"range": "60d"}, "VALIDATION_ERROR")
        self.err("logs.query", {"status": "maybe"}, "VALIDATION_ERROR")
        self.err("logs.query", {"ip": "not-an-ip"}, "VALIDATION_ERROR")
        self.err("logs.query", {"keyword": "k" * 101}, "VALIDATION_ERROR")
        self.err("logs.query", {"user": "a\nb"}, "VALIDATION_ERROR")

    def test_pagination_reaches_rows_beyond_old_event_cap(self):
        template = self.events[0]
        events = []
        for index in range(20050):
            item = dict(template)
            item["ts"] = NOW - index * 2 - 1
            item["user"] = "page%05d" % index
            item["raw"] = "Accepted publickey for page%05d from 203.0.113.5" % index
            events.append(item)
        self.reader = FakeReader(events)
        self.service.log_reader_factory = lambda host: self.reader
        last = self.ok("logs.query", {"page": 201, "page_size": 100})
        self.assertEqual(last["total_rows"], 20050)
        self.assertEqual(last["page"], 201)
        self.assertEqual(len(last["items"]), 50)
        self.assertEqual(last["stats"]["total_attempts"], 20050)
        first = self.ok("logs.query", {"page": 1, "page_size": 100})
        self.assertEqual(len(first["items"]), 100)
        self.assertEqual(first["items"][0]["user"], "page00000")

    def test_unavailable_source_query_and_export(self):
        self.reader.available = False
        result = self.ok("logs.query", {})
        self.assertEqual(result["items"], [])
        self.assertFalse(result["source"]["available"])
        self.assertTrue(result["source"]["notes"])
        self.assertEqual(result["stats"]["total_attempts"], 0)
        self.err("logs.export", {}, "UNSUPPORTED")

    def test_export_csv_bom_and_injection(self):
        self.reader.base_events.insert(0, {
            "ts": NOW - 5, "status": "failed", "user": "=SUM(A1)", "ip": "203.0.113.9", "port": 1,
            "auth": "password", "invalid_user": True, "repeat": 1, "fingerprint": "",
            "raw": "+cmd|\"quoted\", line", "source": "auth.log",
        })
        exported = self.ok("logs.export", {"status": "failed"})
        self.assertTrue(exported["content"].startswith("\ufeff"))
        self.assertTrue(exported["content"].endswith("\r\n"))
        self.assertIn("'=SUM(A1)", exported["content"])
        self.assertIn("'+cmd", exported["content"])
        self.assertEqual(exported["row_count"], 4)
        self.assertNotIn("truncated", exported)
        self.assertNotIn("source_truncated", exported)
        self.assertTrue(exported["filename"].startswith("ssh-login-"))

    def test_export_includes_rows_beyond_old_cap(self):
        template = self.events[0]
        for index in range(5005):
            item = dict(template)
            item["ts"] = NOW - 100 - index
            item["user"] = "bulk%05d" % index
            item["raw"] = "Accepted publickey for bulk%05d from 203.0.113.5" % index
            self.reader.base_events.append(item)
        exported = self.ok("logs.export", {"range": "24h"})
        self.assertEqual(exported["row_count"], 5010)
        self.assertEqual(exported["content"].count("\r\n"), 5011)
        self.assertNotIn("truncated", exported)
        self.assertNotIn("source_truncated", exported)

    def test_export_empty_available_dataset_and_dashboard(self):
        dashboard = self.ok("dashboard.get", {})
        self.assertEqual(dashboard["accounts"]["total"], 4)
        self.assertEqual(dashboard["accounts"]["ssh_shell"], 2)
        self.assertEqual(dashboard["logins"]["success_attempts"], 2)
        self.assertEqual(dashboard["logins"]["failed_attempts"], 5)
        self.assertTrue(dashboard["logins"]["available"])
        self.assertFalse(dashboard["sshd"]["available"])
        empty_reader = FakeReader([], available=True)
        self.service.log_reader_factory = lambda host: empty_reader
        result = self.ok("logs.query", {"range": "1h"})
        self.assertEqual(result["items"], [])
        self.assertTrue(result["source"]["available"])
        exported = self.ok("logs.export", {})
        self.assertEqual(exported["row_count"], 0)
        self.assertEqual(exported["content"].count("\r\n"), 1)
