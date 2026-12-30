# -*- coding: utf-8 -*-
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN_DIR = os.path.dirname(os.path.dirname(HERE))
if PLUGIN_DIR not in sys.path:
    sys.path.insert(0, PLUGIN_DIR)
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from fakehost import FakeHost
from sshcenter.host import CmdResult
from sshcenter.sshd import get_sshd_status


class SshdStatusTests(unittest.TestCase):
    def setUp(self):
        self.host = FakeHost()
        self.host.available.update(["systemctl", "sshd"])

    def test_active_service_and_effective_settings(self):
        self.host.responses[("systemctl", "is-active", "sshd")] = CmdResult(0, "active\n", "")
        self.host.responses[("sshd", "-T")] = CmdResult(0, "\n".join([
            "port 2222", "port 22", "passwordauthentication no", "permitrootlogin no",
            "pubkeyauthentication yes", "kbdinteractiveauthentication yes",
        ]) + "\n", "")
        info = get_sshd_status(self.host)
        self.assertTrue(info["available"])
        self.assertEqual(info["state"], "active")
        self.assertEqual(info["unit"], "sshd")
        self.assertEqual(info["ports"], [2222, 22])
        self.assertEqual(info["settings"]["password_authentication"], "no")
        self.assertEqual(info["settings"]["permit_root_login"], "no")
        self.assertEqual(info["settings"]["pubkey_authentication"], "yes")
        self.assertEqual(info["settings"]["keyboard_interactive"], "yes")
        self.assertEqual(info["error"], "")

    def test_inactive_fallback_and_config_failure(self):
        self.host.responses[("systemctl", "is-active", "sshd")] = CmdResult(3, "inactive\n", "")
        self.host.responses[("systemctl", "is-active", "ssh")] = CmdResult(4, "unknown\n", "")
        self.host.responses[("sshd", "-T")] = CmdResult(255, "", "sshd: no hostkeys available\n")
        info = get_sshd_status(self.host)
        self.assertEqual(info["state"], "inactive")
        self.assertIsNone(info["settings"])
        self.assertIn("no hostkeys available", info["error"])
        self.assertEqual(info["ports"], [])
        self.assertTrue(info["available"])

    def test_missing_sshd(self):
        self.host.available.discard("sshd")
        self.host.available.discard("systemctl")
        info = get_sshd_status(self.host)
        self.assertFalse(info["available"])
        self.assertEqual(info["state"], "unavailable")
        self.assertIsNone(info["settings"])
        self.assertTrue(info["notes"])

