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
from sshcenter.keys import parse_authorized_keys
from sshcenter.paths import Paths
from sshcenter.service import Service
from sshcenter.store import Store
from test_keys_and_validation import ed_key


class KeyServiceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.host = FakeHost()
        self.paths = Paths(plugin_dir=PLUGIN_DIR, data_dir=os.path.join(self.tmp.name, "data"))
        self.paths.ensure()
        self.store = Store(self.paths)
        self.panel_logs = []
        self.service = Service(self.host, self.paths, self.store, panel_logger=self.panel_logs.append)
        self.keys = [ed_key(seed, "key%d" % seed) for seed in range(1, 40)]

    def ok(self, op, params=None):
        return self.service.handle(op, params or {}, "admin", "192.0.2.10")

    def err(self, op, params=None, code=None):
        with self.assertRaises(AppError) as ctx:
            self.ok(op, params or {})
        if code is not None:
            self.assertEqual(ctx.exception.code, code, ctx.exception.message)
        return ctx.exception

    def add(self, username, index):
        return self.ok("keys.add", {"username": username, "public_key": self.keys[index]})

    def backup_items(self, username="alice"):
        return self.ok("keys.backups", {"username": username})["items"]

    def test_add_list_duplicate_and_managed_flag(self):
        data = self.add("alice", 0)
        fingerprint = data["added"]["fingerprint"]
        self.assertTrue(data["added"]["managed"])
        self.assertTrue(fingerprint.startswith("SHA256:"))
        listing = self.ok("keys.list", {"username": "alice"})
        self.assertTrue(listing["exists"])
        self.assertTrue(listing["can_edit"])
        self.assertEqual(len(listing["keys"]), 1)
        self.assertEqual(listing["keys"][0]["fingerprint"], fingerprint)
        self.assertTrue(listing["keys"][0]["managed"])
        self.assertEqual(listing["keys"][0]["duplicate_count"], 1)
        self.assertEqual(self.backup_items(), [])
        self.err("keys.add", {"username": "alice", "public_key": self.keys[0] + " renamed"}, "CONFLICT")
        self.add("alice", 1)
        listing = self.ok("keys.list", {"username": "alice"})
        self.assertEqual(len(listing["keys"]), 2)
        self.assertEqual(len(self.backup_items()), 1)
        text = self.host.key_files["alice"]["text"]
        self.assertTrue(text.endswith("\n"))
        self.assertEqual(len(parse_authorized_keys(text)["keys"]), 2)
        audit = self.store.list_audit(1, 20)[1]
        self.assertEqual(audit[0]["action"], "key.add")
        self.assertIn("SHA256:", audit[0]["message"])
        self.assertNotIn(self.keys[0].split()[1], audit[0]["message"])

    def test_existing_options_preserved_and_removable(self):
        option_line = "from=\"10.0.0.1\",no-pty " + self.keys[1]
        original = "# keep this comment\n" + option_line + "\n" + self.keys[2] + "\n"
        self.host.key_files["alice"] = {"exists": True, "text": original, "issues": [], "warnings": []}
        listing = self.ok("keys.list", {"username": "alice"})
        self.assertEqual(len(listing["keys"]), 2)
        option_key = [item for item in listing["keys"] if item["options_present"]][0]
        self.assertEqual(option_key["comment"], "key2")
        parsed = parse_authorized_keys(option_line)["keys"][0]
        self.add("alice", 3)
        self.assertIn("from=\"10.0.0.1\"", self.host.key_files["alice"]["text"])
        self.assertIn(self.keys[3], self.host.key_files["alice"]["text"])
        result = self.ok("keys.remove", {"username": "alice", "fingerprint": parsed["fingerprint"]})
        self.assertEqual(result["removed"], 1)
        current = self.host.key_files["alice"]["text"]
        self.assertIn("# keep this comment", current)
        self.assertNotIn(option_line, current)
        self.assertIn(self.keys[2], current)
        self.assertEqual(len(self.backup_items()), 2)

    def test_invalid_keys_leave_file_unchanged(self):
        self.add("alice", 0)
        before = self.host.key_files["alice"]["text"]
        bad_inputs = [
            "from=\"10.0.0.1\" " + self.keys[1],
            self.keys[0] + " duplicate",
            "ssh-rsa not-base64 comment",
            "ssh-ed25519 " + "A" * 300,
        ]
        for value in bad_inputs:
            with self.assertRaises(AppError):
                self.ok("keys.add", {"username": "alice", "public_key": value})
        self.assertEqual(self.host.key_files["alice"]["text"], before)
        self.host.key_tool_error = "公钥格式校验失败"
        self.err("keys.add", {"username": "alice", "public_key": self.keys[1]}, "VALIDATION_ERROR")
        self.assertEqual(self.host.key_files["alice"]["text"], before)

    def test_backup_restore_and_nonexistent_ids(self):
        self.add("alice", 0)
        self.add("alice", 1)
        self.ok("keys.remove", {"username": "alice", "fingerprint": parse_authorized_keys(self.keys[0])["keys"][0]["fingerprint"]})
        items = self.backup_items()
        self.assertEqual(len(items), 2)
        only_first = [item for item in items if item["key_count"] == 1][0]
        self.assertTrue(only_first["created_at_text"])
        restored = self.ok("keys.restore", {"username": "alice", "backup_id": only_first["id"]})
        self.assertEqual(restored["restored"]["key_count"], 1)
        listing = self.ok("keys.list", {"username": "alice"})
        fingerprints = [item["fingerprint"] for item in listing["keys"]]
        self.assertEqual(fingerprints, [parse_authorized_keys(self.keys[0])["keys"][0]["fingerprint"]])
        self.assertNotIn(self.keys[2], self.host.key_files["alice"]["text"])
        self.assertIn(only_first["id"], [item["id"] for item in self.backup_items()])
        self.assertLessEqual(len(self.backup_items()), 5)
        self.err("keys.restore", {"username": "alice", "backup_id": "../../etc/passwd"}, "VALIDATION_ERROR")
        self.err("keys.restore", {"username": "alice", "backup_id": "20261230-100000-abcdef.bak"}, "NOT_FOUND")

    def test_backup_retention_keeps_five(self):
        self.add("alice", 0)
        for index in range(1, 9):
            self.add("alice", index)
        items = self.backup_items()
        self.assertEqual(len(items), 5)
        self.assertEqual(self.ok("keys.backups", {"username": "alice"})["retention"], 5)

    def test_remove_all_duplicate_lines(self):
        parsed = parse_authorized_keys(self.keys[0])["keys"][0]
        self.host.key_files["alice"] = {
            "exists": True, "text": self.keys[0] + "\n" + self.keys[0] + "\n",
            "issues": [], "warnings": [],
        }
        listing = self.ok("keys.list", {"username": "alice"})
        self.assertEqual(listing["keys"][0]["duplicate_count"], 2)
        result = self.ok("keys.remove", {"username": "alice", "fingerprint": parsed["fingerprint"]})
        self.assertEqual(result["removed"], 2)
        listing = self.ok("keys.list", {"username": "alice"})
        self.assertEqual(listing["keys"], [])
        self.assertEqual(self.host.key_files["alice"]["text"], "")

    def test_root_requires_username_confirmation(self):
        self.err("keys.add", {"username": "root", "public_key": self.keys[0]}, "VALIDATION_ERROR")
        self.ok("keys.add", {"username": "root", "public_key": self.keys[0], "confirm_username": "root"})
        fingerprint = parse_authorized_keys(self.keys[0])["keys"][0]["fingerprint"]
        self.err("keys.remove", {"username": "root", "fingerprint": fingerprint}, "VALIDATION_ERROR")
        self.ok("keys.remove", {"username": "root", "fingerprint": fingerprint, "confirm_username": "root"})
        self.host.add_account("toor", 0, 0, "/root", "/bin/bash", "toor", "$6$fake$hash")
        listing = self.ok("keys.list", {"username": "toor"})
        self.assertEqual(listing["username"], "toor")
        self.ok("keys.add", {"username": "toor", "public_key": self.keys[0]})
        self.assertEqual(len(self.ok("keys.list", {"username": "toor"})["keys"]), 1)

    def test_unsafe_key_file_blocks_all_writes(self):
        self.host.key_files["alice"] = {
            "exists": True, "text": "", "issues": ["authorized_keys 是符号链接，已拒绝写入"], "warnings": [],
        }
        listing = self.ok("keys.list", {"username": "alice"})
        self.assertFalse(listing["can_edit"])
        self.assertTrue(listing["issues"])
        self.err("keys.add", {"username": "alice", "public_key": self.keys[0]}, "CONFLICT")
        fingerprint = parse_authorized_keys(self.keys[0])["keys"][0]["fingerprint"]
        self.err("keys.remove", {"username": "alice", "fingerprint": fingerprint}, "CONFLICT")
        backup_id = "20261230-100000-abcdef.bak"
        self.host.files[os.path.join(self.paths.user_backup_dir("alice"), backup_id)] = self.keys[1] + "\n"
        self.err("keys.restore", {"username": "alice", "backup_id": backup_id}, "CONFLICT")
        self.assertEqual(self.host.key_files["alice"]["text"], "")

    def test_missing_account_and_bad_fingerprint(self):
        self.err("keys.list", {"username": "nobodyhere"}, "NOT_FOUND")
        self.err("keys.backups", {"username": "ghost"}, "NOT_FOUND")
        self.err("keys.remove", {"username": "alice", "fingerprint": "MD5:abc"}, "VALIDATION_ERROR")
        self.err("keys.remove", {"username": "alice", "fingerprint": "SHA256:" + "A" * 43}, "NOT_FOUND")
