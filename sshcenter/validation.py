# -*- coding: utf-8 -*-
"""Input validation shared by controllers and services."""
import ipaddress
import re

from .errors import AppError

USERNAME_RE = re.compile(r"^[a-z_][a-z0-9_-]{0,31}$")
FINGERPRINT_RE = re.compile(r"^SHA256:[A-Za-z0-9+/]{43}={0,2}$")

RESERVED_USERNAMES = frozenset([
    "root", "daemon", "bin", "sys", "sync", "games", "man", "lp", "mail", "news",
    "uucp", "proxy", "backup", "list", "irc", "gnats", "nobody", "nfsnobody",
    "www-data", "messagebus", "syslog", "sshd", "systemd-network",
    "systemd-resolve", "systemd-timesync", "systemd-coredump", "_apt", "ntp",
    "tss", "uuidd", "tcpdump", "nginx", "mysql", "mongodb", "postgres", "redis",
    "dockremap", "chrony", "polkitd", "dbus",
])


def _bad(message, field=None, **details):
    if field:
        details["field"] = field
    raise AppError("VALIDATION_ERROR", message, details)


class Params(object):
    """Typed accessors for the JSON params object sent by the panel UI."""

    def __init__(self, raw):
        if raw is None:
            raw = {}
        if not isinstance(raw, dict):
            _bad("请求参数格式不正确")
        self._raw = raw

    def has(self, name):
        return name in self._raw and self._raw[name] is not None and self._raw[name] != ""

    def get(self, name, default=None):
        value = self._raw.get(name, default)
        return default if value is None else value

    def text(self, name, default="", max_len=256, required=False, field=None):
        value = self._raw.get(name, default)
        if value is None:
            value = default
        if not isinstance(value, str):
            _bad("参数 %s 必须是字符串" % (field or name), field=field or name)
        value = value.strip()
        if required and not value:
            _bad("请填写 %s" % (field or name), field=field or name)
        if len(value) > max_len:
            _bad("参数 %s 过长" % (field or name), field=field or name)
        return value

    def boolean(self, name, default=False):
        value = self._raw.get(name, default)
        if value is None or value == "":
            return default
        if isinstance(value, bool):
            return value
        if isinstance(value, int) and value in (0, 1):
            return bool(value)
        if isinstance(value, str):
            lowered = value.strip().lower()
            if lowered in ("1", "true", "yes", "on"):
                return True
            if lowered in ("0", "false", "no", "off"):
                return False
        _bad("参数 %s 必须是布尔值" % name, field=name)

    def integer(self, name, default, min_value=None, max_value=None):
        value = self._raw.get(name, default)
        if value is None or value == "":
            value = default
        if isinstance(value, bool):
            _bad("参数 %s 必须是整数" % name, field=name)
        try:
            number = int(value)
        except (TypeError, ValueError):
            _bad("参数 %s 必须是整数" % name, field=name)
        if isinstance(value, float) and not value.is_integer():
            _bad("参数 %s 必须是整数" % name, field=name)
        if min_value is not None and number < min_value:
            _bad("参数 %s 小于允许值" % name, field=name)
        if max_value is not None and number > max_value:
            _bad("参数 %s 超过允许值" % name, field=name)
        return number

    def choice(self, name, choices, default=None):
        value = self._raw.get(name, default)
        if value is None or value == "":
            value = default
        if value not in choices:
            _bad("参数 %s 的取值不受支持" % name, field=name)
        return value


def validate_username(value):
    if not isinstance(value, str) or not USERNAME_RE.match(value):
        _bad("用户名只能由小写字母、数字、下划线和连字符组成，且以字母或下划线开头，最长 32 位", field="username")
    return value


def validate_new_username(value):
    validate_username(value)
    if value in RESERVED_USERNAMES:
        _bad("该用户名是系统保留名，不能使用", field="username")
    return value


def validate_password(password, username):
    if not isinstance(password, str):
        _bad("密码必须是字符串", field="password")
    if len(password) < 12:
        _bad("密码至少需要 12 个字符", field="password")
    if len(password) > 128:
        _bad("密码不能超过 128 个字符", field="password")
    if any(ch in password for ch in ("\x00", "\r", "\n")):
        _bad("密码不能包含空字符或换行", field="password")
    if password.strip().lower() == username.lower():
        _bad("密码不能与用户名相同", field="password")
    return password


def validate_fingerprint(value):
    if not isinstance(value, str) or not FINGERPRINT_RE.match(value):
        _bad("公钥指纹格式不正确", field="fingerprint")
    return value


def validate_ip_filter(value):
    if not isinstance(value, str):
        _bad("IP 地址格式不正确", field="ip")
    value = value.strip()
    if not value:
        return ""
    try:
        return str(ipaddress.ip_address(value))
    except ValueError:
        _bad("IP 地址格式不正确", field="ip")


def clean_search(value):
    if value is None:
        return ""
    if not isinstance(value, str):
        _bad("搜索内容必须是字符串", field="keyword")
    value = value.strip()
    if len(value) > 100:
        _bad("搜索内容不能超过 100 个字符", field="keyword")
    return value


def has_control_chars(value):
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in value)
