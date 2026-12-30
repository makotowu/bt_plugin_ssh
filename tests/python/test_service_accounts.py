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
from test_keys_and_validation import ed_key


class AccountServiceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.host = FakeHost()
        self.paths = Paths(plugin_dir=PLUGIN_DIR, data_dir=os.path.join(self.tmp.name, "data"))
        self.paths.ensure()
        self.store = Store(self.paths)
        self.panel_logs = []
        self.service = Service(self.host, self.paths, self.store, panel_logger=self.panel_logs.append)
        self.key1 = ed_key(11, "laptop")
        self.key2 = ed_key(12, "backup")

    def ok(self, op, params=None):
        return self.service.handle(op, params or {}, "admin", "192.0.2.10")

    def err(self, op, params=None, code=None):
        with self.assertRaises(AppError) as ctx:
            self.ok(op, params or {})
        if code is not None:
            self.assertEqual(ctx.exception.code, code, ctx.exception.message)
        return ctx.exception

    def audit_rows(self):
        return self.store.list_audit(1, 100)[1]

    def seed(self, username, shadow, shell="/bin/bash", uid=1002):
        self.host.add_account(username, uid, uid, "/home/" + username, shell, username, shadow)

    def test_list_scope_filters_and_root_capabilities(self):
        self.seed("bob", "!", shell="/usr/sbin/nologin", uid=1002)
        data = self.ok("accounts.list", {"page": 1, "page_size": 20})
        names = [item["username"] for item in data["items"]]
        self.assertEqual(names, ["root", "daemon", "alice", "bob", "nobody"])
        self.assertIn("daemon", names)
        self.assertIn("nobody", names)
        root = [item for item in data["items"] if item["username"] == "root"][0]
        self.assertFalse(root["capabilities"]["delete"])
        self.assertFalse(root["capabilities"]["change_shell"])
        self.assertTrue(root["capabilities"]["reset_password"])
        self.assertTrue(root["capabilities"]["manage_keys"])
        self.assertTrue(root["capabilities"]["require_confirm_username"])
        alice = [item for item in data["items"] if item["username"] == "alice"][0]
        self.assertTrue(alice["ssh_shell"])
        self.assertEqual(alice["password_state"], "set")
        self.assertTrue(alice["capabilities"]["delete"])
        daemon = [item for item in data["items"] if item["username"] == "daemon"][0]
        self.assertEqual(daemon["uid"], 1)
        self.assertFalse(daemon["ssh_shell"])
        self.assertTrue(daemon["capabilities"]["reset_password"])
        self.assertTrue(daemon["capabilities"]["change_shell"])
        self.assertTrue(daemon["capabilities"]["manage_keys"])
        self.assertTrue(daemon["capabilities"]["delete"])
        ssh_names = [item["username"] for item in self.ok("accounts.list", {"filter": "ssh"})["items"]]
        self.assertEqual(ssh_names, ["root", "alice"])
        disabled = [item["username"] for item in self.ok("accounts.list", {"filter": "disabled"})["items"]]
        self.assertEqual(disabled, ["daemon", "bob", "nobody"])
        nopass = [item["username"] for item in self.ok("accounts.list", {"filter": "nopassword"})["items"]]
        self.assertEqual(nopass, ["daemon", "bob", "nobody"])
        searched = [item["username"] for item in self.ok("accounts.list", {"search": "ALI"})["items"]]
        self.assertEqual(searched, ["alice"])
        detail = self.ok("accounts.detail", {"username": "alice"})
        self.assertEqual(detail["account"]["username"], "alice")
        self.assertIn("/bin/bash", detail["shell_options"]["all"])
        self.assertTrue(any("AllowUsers" in note for note in detail["notes"]))

    def test_system_account_can_be_managed(self):
        detail = self.ok("accounts.detail", {"username": "daemon"})
        caps = detail["account"]["capabilities"]
        self.assertTrue(caps["reset_password"])
        self.assertTrue(caps["change_shell"])
        self.assertTrue(caps["manage_keys"])
        self.assertTrue(caps["delete"])
        changed = self.ok("accounts.set_shell", {"username": "daemon", "shell": "/bin/bash"})
        self.assertEqual(changed["account"]["shell"], "/bin/bash")
        self.assertTrue(changed["account"]["ssh_shell"])
        password = self.ok("accounts.set_password", {
            "username": "daemon", "password_mode": "generate", "confirm_unlock": True,
        })
        self.assertEqual(len(password["generated_password"]), 20)
        self.assertEqual(password["account"]["password_state"], "set")
        locked = self.ok("accounts.lock_password", {"username": "daemon"})
        self.assertEqual(locked["account"]["password_state"], "locked")
        unlocked = self.ok("accounts.unlock_password", {"username": "daemon"})
        self.assertEqual(unlocked["account"]["password_state"], "set")
        added = self.ok("keys.add", {"username": "daemon", "public_key": self.key1})
        self.assertEqual(added["username"], "daemon")
        listing = self.ok("keys.list", {"username": "daemon"})
        self.assertEqual(len(listing["keys"]), 1)
        self.ok("keys.remove", {"username": "daemon", "fingerprint": listing["keys"][0]["fingerprint"]})
        removed = self.ok("accounts.delete", {"username": "daemon", "confirm_username": "daemon"})
        self.assertTrue(removed["username"] == "daemon")
        self.assertIsNone(self.host.get_account("daemon"))

    def test_create_with_generated_password_and_key(self):
        data = self.ok("accounts.create", {
            "username": "carol", "shell": "/bin/bash", "password_mode": "generate",
            "public_key": self.key1,
        })
        password = data["generated_password"]
        self.assertEqual(len(password), 20)
        self.assertTrue(data["key_added"])
        self.assertEqual(data["account"]["username"], "carol")
        self.assertEqual(data["account"]["key_count"], 1)
        self.assertEqual(data["account"]["password_state"], "set")
        self.assertIsNotNone(self.host.get_account("carol"))
        self.assertFalse(self.host.shadow_hash("carol").startswith("!"))
        self.assertIn("carol", self.host.key_files)
        self.assertIn(self.key1.split()[1], self.host.key_files["carol"]["text"])
        useradd = self.host.commands_named("useradd")[0]
        self.assertEqual(useradd[-2:], ["--", "carol"])
        self.assertIn("-m", useradd)
        passwd_commands = [c for c in self.host.commands if c["argv"] == ["chpasswd"]]
        self.assertEqual(len(passwd_commands), 1)
        self.assertEqual(passwd_commands[0]["input"], "carol:" + password + "\n")
        for command in self.host.commands:
            self.assertNotIn(password, " ".join(command["argv"] or []))
        rows = self.audit_rows()
        self.assertEqual(rows[0]["action"], "account.create")
        self.assertEqual(rows[0]["result"], "success")
        self.assertNotIn(password, rows[0]["message"])
        self.assertNotIn(password, " ".join(self.panel_logs))
        created = self.ok("accounts.detail", {"username": "carol"})["account"]
        self.assertEqual(created["key_count"], 1)
        self.assertTrue(created["capabilities"]["unlock_password"] is False)

    def test_create_key_only_and_parameter_validation(self):
        data = self.ok("accounts.create", {"username": "carol", "password_mode": "none", "public_key": self.key1})
        self.assertEqual(data["account"]["password_state"], "unset")
        self.assertTrue(data["key_added"])
        self.assertEqual(len(self.host.commands_named("chpasswd")), 0)
        self.err("accounts.create", {"username": "nobody2", "password_mode": "none"}, "VALIDATION_ERROR")
        self.err("accounts.create", {"username": "nobody3", "password_mode": "none", "public_key": self.key1, "force_change": True}, "VALIDATION_ERROR")
        self.err("accounts.create", {"username": "BadName", "password_mode": "generate"}, "VALIDATION_ERROR")
        self.err("accounts.create", {"username": "root", "password_mode": "generate"}, "VALIDATION_ERROR")
        self.err("accounts.create", {"username": "alice", "password_mode": "generate"}, "CONFLICT")
        self.host.groups["dave"] = {"name": "dave", "gid": 3000}
        self.err("accounts.create", {"username": "dave", "password_mode": "generate"}, "CONFLICT")
        self.err("accounts.create", {
            "username": "erin", "password_mode": "custom", "password": "short",
            "public_key": self.key1,
        }, "VALIDATION_ERROR")
        self.assertNotIn("erin", self.host.accounts)

    def test_create_rolls_back_when_chage_fails(self):
        self.host.fail_next("chage", rc=1, stderr="chage: failure")
        exc = self.err("accounts.create", {
            "username": "dave", "password_mode": "generate", "force_change": True,
        }, "COMMAND_FAILED")
        self.assertIn("已回滚", exc.message)
        self.assertTrue(exc.details.get("rolled_back"))
        self.assertNotIn("dave", self.host.accounts)
        self.assertIn("-r", self.host.commands_named("userdel")[0])
        self.assertEqual(self.audit_rows()[0]["result"], "failed")

    def test_create_reports_partial_when_rollback_fails(self):
        self.host.fail_next("chage", rc=1, stderr="chage: failure")
        self.host.fail_next("userdel", rc=1, stderr="userdel: failure")
        exc = self.err("accounts.create", {
            "username": "dave", "password_mode": "generate", "force_change": True,
        }, "PARTIAL")
        self.assertIn("回滚失败", exc.message)
        self.assertFalse(exc.details.get("rolled_back"))
        self.assertIn("dave", self.host.accounts)
        self.assertEqual(self.audit_rows()[0]["result"], "partial")

    def test_set_password_unlock_confirmation_and_root_confirmation(self):
        self.seed("bob", "!$6$fake$hash")
        password = "ValidPassw0rd!2026"
        exc = self.err("accounts.set_password", {
            "username": "bob", "password_mode": "custom", "password": password,
        }, "CONFLICT")
        self.assertTrue(exc.details.get("requires_unlock_confirmation"))
        self.assertEqual(len(self.host.commands_named("chpasswd")), 0)
        data = self.ok("accounts.set_password", {
            "username": "bob", "password_mode": "custom", "password": password,
            "confirm_unlock": True,
        })
        self.assertEqual(data["account"]["password_state"], "set")
        self.assertFalse(self.host.shadow_hash("bob").startswith("!"))
        self.assertEqual(self.host.commands_named("chpasswd")[0], ["chpasswd"])
        for command in self.host.commands:
            self.assertNotIn(password, " ".join(command["argv"] or []))
        self.err("accounts.set_password", {
            "username": "root", "password_mode": "custom", "password": password,
        }, "VALIDATION_ERROR")
        root_data = self.ok("accounts.set_password", {
            "username": "root", "password_mode": "custom", "password": password,
            "confirm_username": "root",
        })
        self.assertEqual(root_data["account"]["password_state"], "set")
        self.seed("emptyuser", "")
        empty_data = self.ok("accounts.set_password", {
            "username": "emptyuser", "password_mode": "custom", "password": password,
        })
        self.assertEqual(empty_data["account"]["password_state"], "set")
        self.err("accounts.set_password", {
            "username": "alice", "password_mode": "custom", "password": "short",
        }, "VALIDATION_ERROR")

    def test_force_change_failure_is_partial(self):
        self.seed("eve", "$6$fake$hash")
        self.host.fail_next("chage", rc=1, stderr="chage: failure")
        exc = self.err("accounts.set_password", {
            "username": "eve", "password_mode": "generate", "force_change": True,
        }, "PARTIAL")
        self.assertIn("密码已设置", exc.message)
        self.assertFalse(self.host.shadow_hash("eve").startswith("!"))
        self.assertEqual(self.audit_rows()[0]["result"], "partial")

    def test_lock_and_unlock_rules(self):
        data = self.ok("accounts.lock_password", {"username": "alice"})
        self.assertEqual(data["account"]["password_state"], "locked")
        self.assertTrue(self.host.shadow_hash("alice").startswith("!"))
        detail = self.ok("accounts.detail", {"username": "alice"})["account"]
        self.assertFalse(detail["capabilities"]["lock_password"])
        self.assertTrue(detail["capabilities"]["unlock_password"])
        self.err("accounts.lock_password", {"username": "alice"}, "CONFLICT")
        unlocked = self.ok("accounts.unlock_password", {"username": "alice"})
        self.assertEqual(unlocked["account"]["password_state"], "set")
        self.err("accounts.unlock_password", {"username": "alice"}, "CONFLICT")
        self.seed("bob", "!")
        self.err("accounts.lock_password", {"username": "bob"}, "CONFLICT")
        self.err("accounts.unlock_password", {"username": "bob"}, "CONFLICT")
        self.seed("emptyuser", "")
        self.err("accounts.lock_password", {"username": "emptyuser"}, "CONFLICT")
        self.err("accounts.lock_password", {"username": "root"}, "FORBIDDEN")
        self.err("accounts.unlock_password", {"username": "root"}, "FORBIDDEN")
        lock_rows = [row for row in self.audit_rows() if row["action"] == "account.lock_password" and row["result"] == "success"]
        self.assertEqual(len(lock_rows), 1)
        self.assertIn("不影响公钥登录", lock_rows[0]["message"])

    def test_set_shell_disable_enable_and_memory(self):
        data = self.ok("accounts.set_shell", {"username": "alice", "shell": "/usr/sbin/nologin"})
        self.assertFalse(data["account"]["ssh_shell"])
        self.assertEqual(data["account"]["previous_shell"], "/bin/bash")
        self.assertEqual(self.store.get_shell_memory("alice")["previous_shell"], "/bin/bash")
        self.assertEqual(self.host.commands_named("usermod")[0][-2:], ["--", "alice"])
        disabled = self.ok("accounts.list", {"filter": "disabled"})["items"]
        self.assertIn("alice", [item["username"] for item in disabled])
        data = self.ok("accounts.set_shell", {"username": "alice", "shell": "/bin/sh"})
        self.assertTrue(data["account"]["ssh_shell"])
        self.assertEqual(data["account"]["previous_shell"], "")
        self.assertIsNone(self.store.get_shell_memory("alice"))
        before = len(self.host.commands)
        self.err("accounts.set_shell", {"username": "alice", "shell": "/tmp/evil"}, "VALIDATION_ERROR")
        self.assertEqual(len(self.host.commands), before)
        self.err("accounts.set_shell", {"username": "root", "shell": "/bin/sh"}, "FORBIDDEN")

    def test_delete_rules_backup_and_home_removal(self):
        self.host.processes["alice"] = [4242]
        self.err("accounts.delete", {"username": "alice", "confirm_username": "alice"}, "CONFLICT")
        self.assertIn("alice", self.host.accounts)
        del self.host.processes["alice"]
        self.err("accounts.delete", {"username": "alice", "confirm_username": "wrong"}, "VALIDATION_ERROR")
        self.err("accounts.delete", {"username": "root", "confirm_username": "root"}, "FORBIDDEN")
        self.err("accounts.delete", {"username": "alice"}, "VALIDATION_ERROR")
        self.host.key_files["alice"] = {
            "exists": True, "text": self.key1 + "\n" + self.key2 + "\n",
            "issues": [], "warnings": [],
        }
        data = self.ok("accounts.delete", {"username": "alice", "confirm_username": "alice"})
        self.assertTrue(data["backup_created"])
        self.assertFalse(data["home_removed"])
        self.assertNotIn("alice", self.host.accounts)
        self.assertTrue(self.host.exists("/home/alice"))
        self.assertEqual(len([name for name in self.host.files if name.endswith(".bak")]), 1)
        self.assertTrue(any("alice" in log for log in self.panel_logs))
        self.seed("deletee", "$6$fake$hash")
        self.host.key_files["deletee"] = {"exists": True, "text": self.key1 + "\n", "issues": [], "warnings": []}
        data = self.ok("accounts.delete", {
            "username": "deletee", "confirm_username": "deletee", "remove_home": True,
        })
        self.assertTrue(data["home_removed"])
        self.assertFalse(self.host.exists("/home/deletee"))
        self.seed("blocked", "$6$fake$hash")
        self.host.key_files["blocked"] = {
            "exists": True, "text": "", "issues": ["authorized_keys 是符号链接，已拒绝写入"], "warnings": [],
        }
        self.err("accounts.delete", {"username": "blocked", "confirm_username": "blocked"}, "CONFLICT")
        self.assertIn("blocked", self.host.accounts)
        self.assertIn("account.delete", [row["action"] for row in self.audit_rows()])

    def test_audit_list_filter_and_no_password_leak(self):
        password = "AnotherStr0ngPass!26"
        self.ok("accounts.create", {"username": "carol", "password_mode": "custom", "password": password})
        self.err("accounts.unlock_password", {"username": "carol"}, "CONFLICT")
        result = self.ok("audit.list", {"page": 1, "page_size": 20})
        self.assertEqual(result["total"], 2)
        self.assertEqual(result["items"][0]["result_label"], "失败")
        self.assertEqual(result["items"][1]["action_label"], "创建账号")
        self.assertTrue(result["items"][1]["time"])
        filtered = self.ok("audit.list", {"keyword": "创建"})
        self.assertEqual(filtered["total"], 1)
        filtered = self.ok("audit.list", {"keyword": "account.lock_password"})
        self.assertEqual(filtered["total"], 0)
        import json
        blob = json.dumps(result, ensure_ascii=False)
        self.assertNotIn(password, blob)
        self.assertNotIn(password, " ".join(self.panel_logs))
