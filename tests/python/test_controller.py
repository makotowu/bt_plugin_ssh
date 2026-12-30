# -*- coding: utf-8 -*-
import os
import sys
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN_DIR = os.path.dirname(os.path.dirname(HERE))
if PLUGIN_DIR not in sys.path:
    sys.path.insert(0, PLUGIN_DIR)

import ssh_center_main as controller_module
from sshcenter.errors import AppError, ok
from ssh_center_main import _parse_params, ssh_center_main


class Obj(object):
    def __init__(self, **values):
        self.__dict__.update(values)


class FakeService(object):
    def __init__(self):
        self.calls = []

    def handle(self, op, params, actor="", client_ip=""):
        self.calls.append((op, params, actor, client_ip))
        if op == "boom":
            raise AppError("CONFLICT", "模拟冲突", {"flag": True})
        if op == "crash":
            raise RuntimeError("unexpected")
        return {"echo": params, "op": op}


class ControllerTests(unittest.TestCase):
    def test_parse_params(self):
        self.assertEqual(_parse_params({}), {})
        self.assertEqual(_parse_params(Obj(params="{\"a\": 1}")), {"a": 1})
        self.assertEqual(_parse_params({"params": "{\"a\": 1}"}), {"a": 1})
        with self.assertRaises(AppError):
            _parse_params({"params": "{bad"})
        with self.assertRaises(AppError):
            _parse_params({"params": "[1,2]"})
        with self.assertRaises(AppError):
            _parse_params({"params": 123})
        with self.assertRaises(AppError):
            _parse_params({"params": "x" * (64 * 1024 + 1)})

    def test_api_envelope_and_actor(self):
        main = ssh_center_main()
        fake = FakeService()
        with mock.patch.object(ssh_center_main, "_make_service", lambda self: fake):
            with mock.patch.object(ssh_center_main, "_actor_and_ip", lambda self: ("paneladmin", "192.0.2.7")):
                result = main.api({"op": "accounts.list", "params": "{\"page\": 2}"})
        self.assertTrue(result["status"])
        self.assertEqual(result["data"]["echo"], {"page": 2})
        self.assertEqual(fake.calls[-1], ("accounts.list", {"page": 2}, "paneladmin", "192.0.2.7"))

    def test_api_reports_expected_and_internal_errors(self):
        main = ssh_center_main()
        fake = FakeService()
        class DummyLog(object):
            def __init__(self, *args, **kwargs):
                pass
            def write(self, message):
                pass
        with mock.patch.object(ssh_center_main, "_make_service", lambda self: fake):
            with mock.patch.object(controller_module, "PluginLog", DummyLog):
                conflict = main.api({"op": "boom", "params": "{}"})
                internal = main.api({"op": "crash", "params": "{}"})
        self.assertFalse(conflict["status"])
        self.assertEqual(conflict["msg"], "模拟冲突")
        self.assertEqual(conflict["data"]["code"], "CONFLICT")
        self.assertTrue(conflict["data"]["details"]["flag"])
        self.assertFalse(internal["status"])
        self.assertEqual(internal["data"]["code"], "INTERNAL")
        self.assertNotIn("unexpected", internal["msg"])

    def test_missing_op_and_index(self):
        main = ssh_center_main()
        fake = FakeService()
        with mock.patch.object(ssh_center_main, "_make_service", lambda self: fake):
            missing = main.api(Obj(op="", params="{}"))
        self.assertFalse(missing["status"])
        self.assertEqual(missing["data"]["code"], "VALIDATION_ERROR")
        index = main.index()
        self.assertTrue(index["status"])
        self.assertEqual(index["data"]["plugin"]["name"], "ssh_center")
