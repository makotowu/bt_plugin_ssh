# -*- coding: utf-8 -*-
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN_DIR = os.path.dirname(os.path.dirname(HERE))
if PLUGIN_DIR not in sys.path:
    sys.path.insert(0, PLUGIN_DIR)

from sshcenter.paths import Paths
from sshcenter.store import Store


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.paths = Paths(plugin_dir=PLUGIN_DIR, data_dir=os.path.join(self.tmp.name, "data"))
        self.paths.ensure()
        self.store = Store(self.paths)

    def test_audit_pagination_and_literal_search(self):
        for index in range(5):
            self.store.add_audit(1000 + index, "admin", "192.0.2.1", "account.create", "u%d" % index, "success", "created u%d" % index)
        self.store.add_audit(2000, "ops", "192.0.2.2", "account.delete", "100%_user", "failed", "literal 100%_value")
        total, rows = self.store.list_audit(1, 3)
        self.assertEqual(total, 6)
        self.assertEqual(len(rows), 3)
        self.assertEqual(rows[0]["target"], "100%_user")
        total, rows = self.store.list_audit(2, 3)
        self.assertEqual(total, 6)
        self.assertEqual(len(rows), 3)
        self.assertEqual(rows[-1]["target"], "u0")
        total, rows = self.store.list_audit(1, 20, "%_")
        self.assertEqual(total, 1)
        self.assertEqual(rows[0]["target"], "100%_user")
        total, rows = self.store.list_audit(1, 20, "admin")
        self.assertEqual(total, 5)
        total, rows = self.store.list_audit(1, 20, "no-such-keyword")
        self.assertEqual(total, 0)

    def test_audit_retention_by_age_and_max_rows(self):
        now = 10 * 86400 * 2
        self.store.add_audit(now - 91 * 86400, "admin", "-", "account.delete", "old", "success", "old")
        for index in range(5):
            self.store.add_audit(now + index, "admin", "-", "account.create", "u%d" % index, "success", "row")
        self.store.prune_audit(now + 10, days=90, max_rows=3)
        total, rows = self.store.list_audit(1, 20)
        self.assertEqual(total, 3)
        self.assertEqual([row["target"] for row in rows], ["u4", "u3", "u2"])

    def test_key_meta_and_shell_memory(self):
        self.store.set_key_meta("alice", "SHA256:a", 100, "admin", "laptop")
        self.store.set_key_meta("alice", "SHA256:a", 200, "ops", "renamed")
        meta = self.store.get_key_meta_map("alice")
        self.assertEqual(meta["SHA256:a"]["added_at"], 200)
        self.assertEqual(meta["SHA256:a"]["comment"], "renamed")
        self.store.delete_key_meta("alice", "SHA256:a")
        self.assertEqual(self.store.get_key_meta_map("alice"), {})
        self.store.set_shell_memory("alice", "/bin/bash", 50)
        self.assertEqual(self.store.get_shell_memory("alice")["previous_shell"], "/bin/bash")
        self.store.set_shell_memory("alice", "/bin/zsh", 60)
        self.assertEqual(self.store.get_shell_memory("alice")["previous_shell"], "/bin/zsh")
        self.store.clear_shell_memory("alice")
        self.assertIsNone(self.store.get_shell_memory("alice"))
        self.store.set_key_meta("alice", "SHA256:b", 1, "admin", "")
        self.store.set_shell_memory("alice", "/bin/bash", 1)
        self.store.delete_user_meta("alice")
        self.assertEqual(self.store.get_key_meta_map("alice"), {})
        self.assertIsNone(self.store.get_shell_memory("alice"))

