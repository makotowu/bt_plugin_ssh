# -*- coding: utf-8 -*-
import base64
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
from sshcenter.errors import AppError
from sshcenter.keys import (
    append_key_text, parse_authorized_keys, parse_public_key_for_add,
    remove_fingerprint_text,
)
from sshcenter.validation import (
    Params, validate_fingerprint, validate_ip_filter, validate_new_username,
    validate_password, validate_username,
)


def ssh_string(value):
    return len(value).to_bytes(4, "big") + value


def mpint(value):
    raw = value.to_bytes((value.bit_length() + 7) // 8, "big")
    if raw[0] & 0x80:
        raw = b"\x00" + raw
    return ssh_string(raw)


def ed_key(seed=1, comment="laptop"):
    blob = ssh_string(b"ssh-ed25519") + ssh_string(bytes([seed]) * 32)
    return "ssh-ed25519 " + base64.b64encode(blob).decode("ascii") + (" " + comment if comment else "")


def rsa_key(bits=2048, comment="rsa"):
    modulus = (1 << (bits - 1)) | 1
    blob = ssh_string(b"ssh-rsa") + mpint(65537) + mpint(modulus)
    return "ssh-rsa " + base64.b64encode(blob).decode("ascii") + " " + comment


def ecdsa_key(comment="ecdsa"):
    point = b"\x04" + bytes(64)
    blob = ssh_string(b"ecdsa-sha2-nistp256") + ssh_string(b"nistp256") + ssh_string(point)
    return "ecdsa-sha2-nistp256 " + base64.b64encode(blob).decode("ascii") + " " + comment


class ValidationTests(unittest.TestCase):
    def test_username_rules(self):
        self.assertEqual(validate_username("root"), "root")
        self.assertEqual(validate_username("ops_user-1"), "ops_user-1")
        for bad in ("", "Alice", "1user", "-user", "bad name", "a" * 33, "user$"):
            with self.assertRaises(AppError):
                validate_username(bad)
        with self.assertRaises(AppError):
            validate_new_username("root")
        with self.assertRaises(AppError):
            validate_new_username("sshd")
        self.assertEqual(validate_new_username("alice"), "alice")

    def test_password_policy(self):
        self.assertEqual(validate_password("a" * 12, "alice"), "a" * 12)
        for bad in ("short", "a" * 11, "a" * 129, "abc\ndef123456", "abc\x00def123456", "alice"):
            with self.assertRaises(AppError):
                validate_password(bad, "alice")

    def test_ip_and_fingerprint(self):
        self.assertEqual(validate_ip_filter(" 2001:db8::1 "), "2001:db8::1")
        self.assertEqual(validate_ip_filter(""), "")
        with self.assertRaises(AppError):
            validate_ip_filter("not-an-ip")
        self.assertTrue(validate_fingerprint("SHA256:" + "A" * 43))
        with self.assertRaises(AppError):
            validate_fingerprint("MD5:abc")

    def test_params(self):
        p = Params({"n": "3", "flag": "true", "name": "  x  ", "kind": "a"})
        self.assertEqual(p.integer("n", 1, 1, 5), 3)
        self.assertTrue(p.boolean("flag"))
        self.assertEqual(p.text("name"), "x")
        self.assertEqual(p.choice("kind", ("a", "b"), "b"), "a")
        with self.assertRaises(AppError):
            p.integer("n", 1, 4, 5)
        with self.assertRaises(AppError):
            p.choice("kind", ("b",), None)
        with self.assertRaises(AppError):
            Params([])


class PublicKeyTests(unittest.TestCase):
    def setUp(self):
        self.host = FakeHost()

    def test_accepts_supported_plain_keys(self):
        for line in (ed_key(1, "laptop"), rsa_key(2048), rsa_key(3072), ecdsa_key()):
            parsed = parse_public_key_for_add(self.host, line)
            self.assertTrue(parsed["fingerprint"].startswith("SHA256:"))
            self.assertEqual(parsed["fingerprint"], parse_public_key_for_add(self.host, line)["fingerprint"])
            self.assertFalse(parsed["options_present"])
            self.assertTrue(parsed["line"].endswith(parsed["comment"]) if parsed["comment"] else True)

    def test_rejects_unsafe_or_wrong_keys(self):
        dsa_blob = ssh_string(b"ssh-dss") + ssh_string(b"x")
        dsa = "ssh-dss " + base64.b64encode(dsa_blob).decode("ascii")
        mismatch = "ssh-rsa " + ed_key(1).split()[1]
        cases = [
            "", "not a key", ed_key(1) + "\n" + ed_key(2), "command=\"x\" " + ed_key(1),
            dsa, rsa_key(1024), mismatch, "ssh-ed25519 !!!notbase64", ed_key(1) + "\x00",
            "ssh-ed25519 " + "A" * 5000,
        ]
        for bad in cases:
            with self.assertRaises(AppError) as ctx:
                parse_public_key_for_add(self.host, bad)
            self.assertEqual(ctx.exception.code, "VALIDATION_ERROR")

    def test_tool_validation_error_is_reported(self):
        self.host.key_tool_error = "公钥格式校验失败"
        with self.assertRaises(AppError):
            parse_public_key_for_add(self.host, ed_key(1))

    def test_parse_authorized_keys_keeps_options_and_counts_unknown(self):
        key1 = ed_key(1, "one")
        key2 = ed_key(2, "two words")
        blob1 = key1.split()[1]
        content = "\n".join([
            "# comment", "", key1,
            "from=\"10.0.0.1\",no-pty " + key2,
            "ssh-rsa this-is-not-valid",
        ]) + "\n"
        parsed = parse_authorized_keys(content)
        self.assertEqual(len(parsed["keys"]), 2)
        self.assertEqual(parsed["unrecognized"], 1)
        self.assertEqual(parsed["keys"][0]["comment"], "one")
        self.assertFalse(parsed["keys"][0]["options_present"])
        self.assertTrue(parsed["keys"][1]["options_present"])
        self.assertEqual(parsed["keys"][1]["comment"], "two words")
        self.assertEqual(parsed["keys"][0]["public_key"], "ssh-ed25519 " + blob1)

    def test_append_and_remove(self):
        key1 = parse_public_key_for_add(self.host, ed_key(1, "one"))
        key2 = parse_public_key_for_add(self.host, ed_key(2, "two"))
        text = append_key_text("existing-without-newline", key1["line"])
        self.assertTrue(text.endswith("\n"))
        text = append_key_text(text, key2["line"])
        self.assertEqual(len(parse_authorized_keys(text)["keys"]), 2)
        after, removed = remove_fingerprint_text(text, key1["fingerprint"])
        self.assertEqual(removed, 1)
        self.assertNotIn(key1["fingerprint"], [k["fingerprint"] for k in parse_authorized_keys(after)["keys"]])
        self.assertIn(key2["fingerprint"], [k["fingerprint"] for k in parse_authorized_keys(after)["keys"]])
        self.assertIn("existing-without-newline", after)
        self.assertNotIn(key1["public_key"], after)

    def test_remove_all_duplicates_leaves_other_lines(self):
        key = parse_public_key_for_add(self.host, ed_key(3, "dup"))["line"]
        text = "# keep me\n" + key + "\n" + key + "\nunknown line\n"
        after, removed = remove_fingerprint_text(text, parse_public_key_for_add(self.host, key)["fingerprint"])
        self.assertEqual(removed, 2)
        self.assertEqual(after, "# keep me\nunknown line\n")
