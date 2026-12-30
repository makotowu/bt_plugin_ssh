# -*- coding: utf-8 -*-
"""Application services: validation, privileged mutations, audit and queries."""
import os
import ipaddress
import posixpath
import re
import secrets
import string
import time
import traceback

from . import __version__
from .errors import AppError
from .keys import (
    append_key_text, parse_authorized_keys, parse_public_key_for_add,
    remove_fingerprint_text,
)
from .logparse import (
    apply_filters, slice_page, summarize, to_csv, top_failed,
)
from .logsource import LogReader
from .pluginlog import PluginLog
from .sshd import get_sshd_status
from .validation import (
    Params, clean_search, has_control_chars, validate_fingerprint,
    validate_ip_filter, validate_new_username, validate_password,
    validate_username,
)

RANGES = [
    ("1h", "最近 1 小时", 3600),
    ("24h", "最近 24 小时", 86400),
    ("7d", "最近 7 天", 604800),
    ("30d", "最近 30 天", 2592000),
]
RANGE_MAP = dict((key, (label, seconds)) for key, label, seconds in RANGES)
PAGE_SIZES = (20, 50, 100)
AUDIT_DAYS = 90
KEY_BACKUP_RETENTION = 5
MAX_SHADOW_LABEL = 64
PW_ALPHABET = string.ascii_letters + string.digits
BACKUP_ID_RE = re.compile(r"^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}\.bak$")
ACCOUNT_FILTERS = ("all", "ssh", "disabled", "locked", "nopassword", "nokey")
LOG_STATUSES = ("all", "success", "failed")
LOGIN_METHODS = ("password", "publickey", "keyboard-interactive", "keyboard-interactive/pam", "gssapi-with-mic", "hostbased", "none")

ACTION_LABELS = {
    "account.create": "创建账号",
    "account.set_password": "设置密码",
    "account.lock_password": "锁定密码",
    "account.unlock_password": "解除密码锁定",
    "account.set_shell": "修改登录 Shell",
    "account.delete": "删除账号",
    "key.add": "添加公钥",
    "key.remove": "删除公钥",
    "key.restore": "恢复公钥备份",
}
RESULT_LABELS = {"success": "成功", "partial": "部分成功", "failed": "失败"}


def _safe_actor(value):
    text = "".join(ch for ch in str(value or "") if ord(ch) >= 32 and ord(ch) != 127).strip()
    return (text or "system")[:64]


def _safe_client_ip(value):
    text = "".join(ch for ch in str(value or "") if ord(ch) >= 32 and ord(ch) != 127).strip()
    return (text or "-")[:64]


class Service(object):
    def __init__(self, host, paths, store, logger=None, log_reader_factory=None, now_fn=None, panel_logger=None):
        self.host = host
        self.paths = paths
        self.store = store
        self.plugin_log = logger or PluginLog(paths)
        self.log_reader_factory = log_reader_factory
        self.now_fn = now_fn or host.now
        self.panel_logger = panel_logger

    # ------------------------------------------------------------ dispatch
    def handle(self, op, raw_params, actor="system", client_ip="-"):
        if not isinstance(op, str) or op not in OPS:
            raise AppError("VALIDATION_ERROR", "不支持的操作")
        ctx = {"actor": _safe_actor(actor), "client_ip": _safe_client_ip(client_ip)}
        return getattr(self, OPS[op])(Params(raw_params), ctx)

    # ------------------------------------------------------------- helpers
    def _now(self):
        return float(self.now_fn())

    def _time_context(self):
        name, offset = self.host.timezone_info()
        return {"timezone": name or "local", "offset_seconds": int(offset)}

    def _fmt(self, ts):
        return self.host.format_time(ts)

    def _first_line(self, text):
        for line in (text or "").splitlines():
            cleaned = " ".join(line.split())
            if cleaned:
                cleaned = "".join(ch for ch in cleaned if ord(ch) >= 32 and ord(ch) != 127)
                return cleaned[:200]
        return ""

    def _command_error(self, result, fallback):
        detail = self._first_line(getattr(result, "stderr", "")) or self._first_line(getattr(result, "stdout", ""))
        if detail:
            return fallback + "：" + detail
        return fallback

    def _audit(self, ctx, action, target, result, message):
        try:
            safe_message = "".join(ch if ord(ch) >= 32 or ch == " " else " " for ch in str(message or ""))[:500]
            self.store.add_audit(
                int(self._now()), ctx.get("actor", "system"), ctx.get("client_ip", "-"),
                action, (str(target or "-")[:64] or "-"), result, safe_message,
            )
        except Exception:
            self.plugin_log.write("audit write failed for %s" % action)

    def _run_mutation(self, ctx, action, target, fn):
        try:
            with self.host.mutation_lock(self.paths.lock_path):
                data, summary = fn()
        except AppError as exc:
            result = "partial" if exc.code == "PARTIAL" else "failed"
            self._audit(ctx, action, target, result, exc.message)
            self._panel_log(action, target, exc.message)
            raise
        except Exception:
            self.plugin_log.write("mutation %s failed:\n%s" % (action, traceback.format_exc()))
            self._audit(ctx, action, target, "failed", "内部错误，操作未完成")
            self._panel_log(action, target, "内部错误，操作未完成")
            raise AppError("INTERNAL", "操作未完成，请查看插件日志后重试")
        self._audit(ctx, action, target, "success", summary)
        self._panel_log(action, target, summary)
        return data

    def _panel_log(self, action, target, message):
        if not self.panel_logger:
            return
        try:
            label = ACTION_LABELS.get(action, action)
            text = "SSH 管理中心：%s %s：%s" % (label, target or "-", message or "")
            self.panel_logger(text[:500])
        except Exception:
            pass

    # ------------------------------------------------------------ accounts
    def _password_state(self, shadow):
        if shadow is None:
            return "unknown"
        if shadow == "":
            return "empty"
        if shadow.startswith("!") or shadow.startswith("*"):
            rest = shadow.lstrip("!")
            if rest and not rest.startswith("*") and not rest.startswith("!"):
                return "locked"
            return "unset"
        return "set"

    def _is_in_scope(self, account):
        return bool(account and account.get("username"))

    def _load_account(self, username):
        validate_username(username)
        account = self.host.get_account(username)
        if account is None:
            raise AppError("NOT_FOUND", "账号不存在：%s" % username)
        return account

    def _load_key_account(self, username):
        return self._load_account(username)

    def _account_view(self, account):
        username = account.get("username", "")
        uid = int(account.get("uid", -1))
        shell = account.get("shell") or ""
        options = self.host.shell_options()
        ssh_shell = shell in options.get("login", [])
        previous_shell = ""
        if not ssh_shell:
            try:
                memory = self.store.get_shell_memory(username)
                if memory:
                    previous_shell = memory.get("previous_shell") or ""
            except Exception:
                previous_shell = ""
        try:
            password_state = self._password_state(self.host.shadow_hash(username))
        except AppError:
            password_state = "unknown"
        key_count = 0
        try:
            state = self.host.inspect_key_file(account)
            if state.get("exists") and not state.get("issues"):
                key_count = len(parse_authorized_keys(state.get("text") or "")["keys"])
        except Exception:
            key_count = 0
        is_root = uid == 0 and username == "root"
        caps = {
            "reset_password": True,
            "lock_password": bool(not is_root and password_state == "set"),
            "unlock_password": bool(not is_root and password_state == "locked"),
            "change_shell": bool(not is_root),
            "manage_keys": True,
            "delete": bool(not is_root),
            "require_confirm_username": bool(is_root),
        }
        return {
            "username": username,
            "uid": uid,
            "gid": int(account.get("gid", -1)),
            "gecos": account.get("gecos") or "",
            "home": account.get("home") or "",
            "shell": shell,
            "is_root": is_root,
            "ssh_shell": bool(ssh_shell),
            "password_state": password_state,
            "key_count": int(key_count),
            "previous_shell": previous_shell,
            "capabilities": caps,
        }

    def _require_root_confirm(self, account, confirm_username):
        if int(account.get("uid", -1)) == 0 and account.get("username") == "root":
            if confirm_username != "root":
                raise AppError(
                    "VALIDATION_ERROR", "涉及 root 的敏感操作需要输入用户名 root 确认",
                    {"field": "confirm_username", "requires_username_confirmation": True, "expected": "root"},
                )

    def _new_password(self):
        return "".join(secrets.choice(PW_ALPHABET) for _ in range(20))

    # ------------------------------------------------------------- meta
    def meta_get(self, params, ctx):
        time_ctx = self._time_context()
        return {
            "plugin": {"name": "ssh_center", "title": "SSH 管理中心", "version": __version__},
            "server": {"now": int(self._now()), "timezone": time_ctx["timezone"], "offset_seconds": time_ctx["offset_seconds"]},
            "ranges": [{"key": key, "label": label, "seconds": seconds} for key, label, seconds in RANGES],
            "page_sizes": list(PAGE_SIZES),
            "limits": {"audit_retention_days": AUDIT_DAYS},
        }

    # ---------------------------------------------------------- dashboard
    def dashboard_get(self, params, ctx):
        try:
            accounts = [self._account_view(acc) for acc in self.host.list_accounts() if self._is_in_scope(acc)]
        except AppError as exc:
            accounts = []
            self.plugin_log.write("dashboard account summary failed: %s" % exc.message)
        summary = {
            "total": len(accounts),
            "ssh_shell": sum(1 for item in accounts if item["ssh_shell"]),
            "disabled_shell": sum(1 for item in accounts if not item["ssh_shell"]),
            "password_set": sum(1 for item in accounts if item["password_state"] == "set"),
            "password_locked": sum(1 for item in accounts if item["password_state"] == "locked"),
            "no_key": sum(1 for item in accounts if item["key_count"] == 0),
        }
        try:
            sshd = get_sshd_status(self.host)
        except AppError as exc:
            sshd = {
                "available": False, "state": "unknown", "unit": "", "ports": [], "settings": None,
                "notes": [exc.message], "error": exc.message,
            }
        try:
            result = self._query_logs(self._log_filters(Params({})), 1, 1)
            source = result["source"]
            logins = {
                "available": bool(source.get("available")),
                "label": result["window"]["label"],
                "success_attempts": result["stats"]["success_attempts"],
                "failed_attempts": result["stats"]["failed_attempts"],
                "total_attempts": result["stats"]["total_attempts"],
                "top_ips": result["top_ips"],
                "top_users": result["top_users"],
                "source": source,
                "notes": list(source.get("notes") or []),
            }
        except Exception as exc:
            self.plugin_log.write("dashboard login summary failed: %s" % type(exc).__name__)
            logins = {
                "available": False, "label": "最近 24 小时", "success_attempts": 0,
                "failed_attempts": 0, "total_attempts": 0, "top_ips": [], "top_users": [],
                "source": {"kind": "none", "available": False, "label": "登录日志不可用", "files": [],
                           "notes": ["无法读取登录日志，请到登录日志页面查看详细原因"],
                           "lines_scanned": 0, "parse_errors": 0, "generated_at": int(self._now())},
                "notes": ["无法读取登录日志，请到登录日志页面查看详细原因"],
            }
        return {"sshd": sshd, "accounts": summary, "logins": logins}

    # ----------------------------------------------------------- accounts
    def accounts_list(self, params, ctx):
        search = clean_search(params.get("search", "")).lower()
        filter_key = params.choice("filter", ACCOUNT_FILTERS, "all")
        page = params.integer("page", 1, 1, 100000)
        page_size = params.integer("page_size", 20, 1, 100)
        if page_size not in PAGE_SIZES:
            raise AppError("VALIDATION_ERROR", "每页数量只支持 20、50 或 100", {"field": "page_size"})
        uid_min = self.host.uid_min()
        items = []
        for account in self.host.list_accounts():
            if not self._is_in_scope(account):
                continue
            view = self._account_view(account)
            if search and search not in view["username"].lower() and search not in (view["gecos"] or "").lower():
                continue
            if filter_key == "ssh" and not view["ssh_shell"]:
                continue
            if filter_key == "disabled" and view["ssh_shell"]:
                continue
            if filter_key == "locked" and view["password_state"] != "locked":
                continue
            if filter_key == "nopassword" and view["password_state"] not in ("unset", "empty"):
                continue
            if filter_key == "nokey" and view["key_count"] != 0:
                continue
            items.append(view)
        items.sort(key=lambda item: (item["uid"], item["username"]))
        total = len(items)
        start = (page - 1) * page_size
        return {
            "items": items[start:start + page_size], "total": total,
            "page": page, "page_size": page_size, "uid_min": uid_min,
        }

    def accounts_detail(self, params, ctx):
        username = validate_username(params.text("username", required=True, max_len=32, field="username"))
        account = self._load_account(username)
        view = self._account_view(account)
        return {
            "account": view,
            "shell_options": self.host.shell_options(),
            "notes": [
                "可登录 Shell 只表示本机 Shell 允许登录；AllowUsers/DenyUsers、Match、PAM 或 2FA 等 sshd 策略仍可能限制登录。",
                "禁用 Shell、锁定密码都不会结束已登录的会话，也不会断开现有连接。",
                "公钥登录与密码锁定相互独立；“密码已锁定”不等于“禁止 SSH 登录”。",
            ],
        }

    def _clear_created_user(self, username):
        try:
            result = self.host.run(["userdel", "-r", "--", username], timeout=30)
            missing = self.host.get_account(username) is None
            return bool(result.rc == 0 and missing)
        except Exception:
            return False

    def accounts_create(self, params, ctx):
        username = params.text("username", required=True, max_len=32, field="username")
        validate_new_username(username)
        options = self.host.shell_options()
        default_shell = "/bin/bash" if "/bin/bash" in options["login"] else (options["login"][0] if options["login"] else "")
        shell = params.text("shell", default=default_shell, max_len=256, field="shell")
        if shell not in options["all"]:
            raise AppError("VALIDATION_ERROR", "选择的登录 Shell 不在系统允许列表中", {"field": "shell"})
        password_mode = params.choice("password_mode", ("none", "generate", "custom"), "none")
        force_change = params.boolean("force_change", False)
        password = None
        if password_mode == "custom":
            password = params.get("password", None)
            validate_password(password, username)
        elif password_mode == "generate":
            password = self._new_password()
        raw_key = params.text("public_key", default="", max_len=8192)
        if password_mode == "none" and not raw_key:
            raise AppError("VALIDATION_ERROR", "请至少生成密码、设置自定义密码或添加一个 SSH 公钥", {"field": "password"})
        if password_mode == "none" and force_change:
            raise AppError("VALIDATION_ERROR", "未设置密码时不能要求下次登录改密", {"field": "force_change"})

        def operation():
            if self.host.get_account(username) is not None:
                raise AppError("CONFLICT", "用户名已存在：%s" % username, {"field": "username"})
            if self.host.get_group(username) is not None:
                raise AppError("CONFLICT", "已存在同名用户组，请先处理该组或更换用户名", {"field": "username"})
            parsed_key = parse_public_key_for_add(self.host, raw_key) if raw_key else None
            result = self.host.run(["useradd", "-m", "-U", "-s", shell, "--", username], timeout=30)
            if result.rc != 0:
                raise AppError("COMMAND_FAILED", self._command_error(result, "创建系统账号失败"))
            created = False
            try:
                account = self.host.get_account(username)
                if account is None:
                    raise AppError("COMMAND_FAILED", "创建系统账号后未能读取到该账号")
                created = True
                if password_mode != "none":
                    self._set_password_locked(account, password, force_change)
                key_added = False
                warnings = []
                if parsed_key is not None:
                    _, key_warnings = self._add_key_locked(account, username, parsed_key, ctx, self._now())
                    key_added = True
                    warnings.extend(key_warnings)
                account = self.host.get_account(username) or account
                data = {
                    "account": self._account_view(account),
                    "key_added": key_added,
                    "warnings": warnings,
                }
                if password_mode == "generate":
                    data["generated_password"] = password
                summary = "已创建账号 %s" % username
                if password_mode != "none":
                    summary += "并设置初始密码"
                if key_added:
                    summary += "，添加 1 个公钥"
                return data, summary
            except Exception as exc:
                rolled = self._clear_created_user(username) if created else True
                try:
                    self.store.delete_user_meta(username)
                except Exception:
                    pass
                if isinstance(exc, AppError):
                    message = exc.message
                    code = "COMMAND_FAILED" if exc.code == "PARTIAL" else exc.code
                    details = dict(getattr(exc, "details", {}) or {})
                else:
                    self.plugin_log.write("account create failed:\n%s" % traceback.format_exc())
                    message = "创建账号过程中出现内部错误"
                    code = "INTERNAL"
                    details = {}
                if rolled:
                    raise AppError(code, message + "；新账号已回滚", dict(details, rolled_back=True))
                self.plugin_log.write("account create rollback failed for %s" % username)
                raise AppError("PARTIAL", message + "；新账号回滚失败，请立即人工检查", dict(details, rolled_back=False))

        return self._run_mutation(ctx, "account.create", username, operation)

    def _set_password_locked(self, account, password, force_change):
        username = account["username"]
        result = self.host.run(["chpasswd"], input_text=username + ":" + password + "\n", timeout=20)
        if result.rc != 0:
            raise AppError("COMMAND_FAILED", "设置密码失败，请检查系统账号工具是否正常")
        try:
            state = self._password_state(self.host.shadow_hash(username))
        except AppError as exc:
            raise AppError("PARTIAL", "密码已提交，但无法验证密码状态：%s" % exc.message, {"done": ["设置密码"]})
        if state != "set":
            raise AppError("COMMAND_FAILED", "设置密码后未能验证到可用密码，请检查系统密码策略")
        if force_change:
            chage = self.host.run(["chage", "-d", "0", "--", username], timeout=20)
            if chage.rc != 0:
                raise AppError(
                    "PARTIAL", "密码已设置，但设置下次登录强制改密失败，请手工执行检查",
                    {"done": ["设置密码"], "pending": ["下次登录强制改密"]},
                )

    def accounts_set_password(self, params, ctx):
        username = validate_username(params.text("username", required=True, max_len=32, field="username"))
        password_mode = params.choice("password_mode", ("generate", "custom"), None)
        force_change = params.boolean("force_change", False)
        confirm_unlock = params.boolean("confirm_unlock", False)
        confirm_username = params.text("confirm_username", default="", max_len=64)
        password = None
        if password_mode == "custom":
            password = params.get("password", None)
            validate_password(password, username)
        elif password_mode == "generate":
            password = self._new_password()

        def operation():
            nonlocal password
            account = self._load_account(username)
            if username == "root":
                self._require_root_confirm(account, confirm_username)
            try:
                current_state = self._password_state(self.host.shadow_hash(username))
            except AppError as exc:
                raise AppError(exc.code, exc.message)
            if current_state in ("locked", "unset") and not confirm_unlock:
                raise AppError(
                    "CONFLICT", "该账号当前不能使用密码登录；设置密码后将恢复密码登录能力，请确认后重试。",
                    {"requires_unlock_confirmation": True},
                )
            self._set_password_locked(account, password, force_change)
            refreshed = self.host.get_account(username) or account
            data = {"account": self._account_view(refreshed), "warnings": []}
            if password_mode == "generate":
                data["generated_password"] = password
            summary = "已设置账号 %s 的密码" % username
            if force_change:
                summary += "，并要求下次登录修改密码"
            if current_state in ("locked", "unset"):
                summary += "（同时恢复密码登录）"
            return data, summary

        return self._run_mutation(ctx, "account.set_password", username, operation)

    def accounts_lock_password(self, params, ctx):
        username = validate_username(params.text("username", required=True, max_len=32, field="username"))

        def operation():
            account = self._load_account(username)
            if username == "root":
                raise AppError("FORBIDDEN", "root 账号的密码不能在此锁定")
            state = self._password_state(self.host.shadow_hash(username))
            if state == "locked":
                raise AppError("CONFLICT", "该账号的密码已经处于锁定状态")
            if state != "set":
                raise AppError("CONFLICT", "该账号当前没有可锁定的密码；请先设置密码或保持现状")
            result = self.host.run(["usermod", "-L", "--", username], timeout=20)
            if result.rc != 0:
                raise AppError("COMMAND_FAILED", self._command_error(result, "锁定密码失败"))
            if self._password_state(self.host.shadow_hash(username)) != "locked":
                raise AppError("COMMAND_FAILED", "锁定密码后未能验证到锁定状态，请手工检查系统账号")
            refreshed = self.host.get_account(username) or account
            return {"account": self._account_view(refreshed)}, "已锁定账号 %s 的密码（不影响公钥登录和已有会话）" % username

        return self._run_mutation(ctx, "account.lock_password", username, operation)

    def accounts_unlock_password(self, params, ctx):
        username = validate_username(params.text("username", required=True, max_len=32, field="username"))

        def operation():
            account = self._load_account(username)
            if username == "root":
                raise AppError("FORBIDDEN", "root 账号不能在此解除密码锁定；请通过设置新密码处理")
            state = self._password_state(self.host.shadow_hash(username))
            if state == "unset":
                raise AppError("CONFLICT", "该账号没有可用的密码哈希，不能解锁；请改用设置密码")
            if state != "locked":
                raise AppError("CONFLICT", "该账号的密码当前未处于锁定状态，无需解锁")
            result = self.host.run(["usermod", "-U", "--", username], timeout=20)
            if result.rc != 0:
                raise AppError("COMMAND_FAILED", self._command_error(result, "解除密码锁定失败"))
            if self._password_state(self.host.shadow_hash(username)) != "set":
                raise AppError("PARTIAL", "已执行解锁命令，但密码状态未恢复为可用，请立即手工检查系统账号", {"manual_check": True})
            refreshed = self.host.get_account(username) or account
            return {"account": self._account_view(refreshed), "warnings": []}, "已解除账号 %s 的密码锁定" % username

        return self._run_mutation(ctx, "account.unlock_password", username, operation)

    def accounts_set_shell(self, params, ctx):
        username = validate_username(params.text("username", required=True, max_len=32, field="username"))
        shell = params.text("shell", required=True, max_len=256, field="shell")
        options = self.host.shell_options()
        if shell not in options["all"]:
            raise AppError("VALIDATION_ERROR", "选择的 Shell 不在系统允许的 Shell 列表中", {"field": "shell"})

        def operation():
            account = self._load_account(username)
            if username == "root":
                raise AppError("FORBIDDEN", "root 账号的登录 Shell 不允许通过本插件修改")
            old_shell = account.get("shell") or ""
            if old_shell == shell:
                return {"account": self._account_view(account)}, "账号 %s 的登录 Shell 未变化" % username
            result = self.host.run(["usermod", "-s", shell, "--", username], timeout=20)
            if result.rc != 0:
                raise AppError("COMMAND_FAILED", self._command_error(result, "修改登录 Shell 失败"))
            refreshed = self.host.get_account(username) or account
            if (refreshed.get("shell") or "") != shell:
                raise AppError("COMMAND_FAILED", "修改 Shell 后未能验证到新的 Shell，请手工检查系统账号")
            login_shells = set(options.get("login") or [])
            now = self._now()
            if shell in login_shells:
                try:
                    self.store.clear_shell_memory(username)
                except Exception:
                    self.plugin_log.write("clear shell memory failed for %s" % username)
                summary = "已将账号 %s 的登录 Shell 设为 %s" % (username, shell)
            else:
                previous_shell = ""
                try:
                    memory = self.store.get_shell_memory(username)
                    if memory:
                        previous_shell = memory.get("previous_shell") or ""
                except Exception:
                    previous_shell = ""
                if not previous_shell and old_shell in login_shells:
                    previous_shell = old_shell
                try:
                    self.store.set_shell_memory(username, previous_shell, int(now))
                except Exception:
                    self.plugin_log.write("set shell memory failed for %s" % username)
                summary = "已禁用账号 %s 的 SSH 登录 Shell（不影响已登录会话）" % username
            return {"account": self._account_view(refreshed)}, summary

        return self._run_mutation(ctx, "account.set_shell", username, operation)

    def _has_active_processes(self, username):
        if self.host.command_exists("ps"):
            result = self.host.run(["ps", "-u", username, "-o", "pid="], timeout=10)
            if result.rc == 0:
                return bool((result.stdout or "").strip())
            if result.rc == 1 and not (result.stderr or "").strip() and not (result.stdout or "").strip():
                return False
            raise AppError("UNSUPPORTED", "无法检查该账号的活动进程，已取消删除")
        if self.host.command_exists("pgrep"):
            result = self.host.run(["pgrep", "-u", username], timeout=10)
            if result.rc == 0:
                return bool((result.stdout or "").strip())
            if result.rc == 1:
                return False
            raise AppError("UNSUPPORTED", "无法检查该账号的活动进程，已取消删除")
        raise AppError("UNSUPPORTED", "系统缺少 ps/pgrep，无法确认账号是否仍被使用，已取消删除")

    def accounts_delete(self, params, ctx):
        username = validate_username(params.text("username", required=True, max_len=32, field="username"))
        remove_home = params.boolean("remove_home", False)
        confirm_username = params.text("confirm_username", default="", max_len=64)

        def operation():
            account = self._load_account(username)
            if username == "root":
                raise AppError("FORBIDDEN", "root 账号不允许删除")
            if confirm_username != username:
                raise AppError("VALIDATION_ERROR", "请输入要删除的用户名以确认操作", {"field": "confirm_username", "expected": username})
            home = account.get("home") or ""
            if remove_home and (not home.startswith("/") or posixpath.normpath(home) == "/"):
                raise AppError("VALIDATION_ERROR", "该账号的家目录路径异常，不能执行同时删除家目录", {"field": "remove_home"})
            home_existed = bool(home and self.host.exists(home))
            if self._has_active_processes(username):
                raise AppError("CONFLICT", "该账号仍有活动进程或登录会话，请先退出登录并停止相关进程后再删除（刚退出 SSH 时可能需要等待几秒）")
            state = self.host.inspect_key_file(account)
            backup_created = False
            if state.get("exists"):
                if state.get("issues"):
                    raise AppError("CONFLICT", "无法安全读取并备份该账号的公钥，已取消删除：%s" % state["issues"][0])
                self._create_key_backup(username, state.get("text") or "", self._now())
                backup_created = True
            command = ["userdel"]
            if remove_home:
                command.append("-r")
            command.extend(["--", username])
            result = self.host.run(command, timeout=60)
            warnings = []
            if self.host.get_account(username) is not None:
                raise AppError("COMMAND_FAILED", self._command_error(result, "删除账号失败"))
            if result.rc != 0:
                detail = self._first_line(result.stderr) or "userdel 返回非零状态"
                warnings.append("账号已从系统删除，但清理家目录/邮件时出现问题：%s" % detail)
            home_removed = bool(remove_home and home_existed and not self.host.exists(home))
            if remove_home and not home_existed:
                warnings.append("账号家目录在删除前不存在，因此没有家目录可移除")
            try:
                self.store.delete_user_meta(username)
            except Exception:
                warnings.append("账号已删除，但清理插件元数据失败，请查看插件日志")
            data = {
                "username": username,
                "home_removed": home_removed,
                "backup_created": backup_created,
                "warnings": warnings,
            }
            summary = "已删除账号 %s" % username
            if remove_home:
                summary += "（已请求同时删除家目录）" if home_removed else "（请求删除家目录，但未能确认家目录已移除）"
            return data, summary

        return self._run_mutation(ctx, "account.delete", username, operation)

    # -------------------------------------------------------------- keys
    def _key_state_or_raise(self, account):
        state = self.host.inspect_key_file(account)
        if state.get("issues"):
            raise AppError("CONFLICT", state["issues"][0])
        return state

    def _key_backup_ids(self, username):
        directory = self.paths.user_backup_dir(username)
        try:
            names = self.host.list_dir(directory)
        except AppError:
            names = []
        ids = [name for name in names if BACKUP_ID_RE.match(name)]
        ids.sort(reverse=True)
        return directory, ids

    def _create_key_backup(self, username, text, now, protect_ids=None):
        directory, ids = self._key_backup_ids(username)
        existing = set(ids)
        backup_id = ""
        for attempt in range(0, 5):
            stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime(float(now)))
            candidate = "%s-%s.bak" % (stamp, secrets.token_hex(3))
            if candidate not in existing:
                backup_id = candidate
                break
        if not backup_id:
            raise AppError("COMMAND_FAILED", "无法生成公钥备份标识，请稍后重试")
        self.host.write_private_file(os.path.join(directory, backup_id), text)
        ids = sorted(existing | set([backup_id]), reverse=True)
        protected = set(protect_ids or [])
        kept = set(name for name in ids if name in protected)
        if len(kept) > KEY_BACKUP_RETENTION:
            kept = set(sorted(kept, reverse=True)[:KEY_BACKUP_RETENTION])
        for name in ids:
            if name in kept:
                continue
            if len(kept) < KEY_BACKUP_RETENTION:
                kept.add(name)
                continue
            try:
                self.host.remove_file(os.path.join(directory, name))
            except AppError:
                pass
        return backup_id

    def _restore_keys_after_failure(self, account, state, previous_exists):
        try:
            if previous_exists:
                self.host.write_key_file(account, state.get("text") or "")
            else:
                key_path = posixpath.join(state.get("home") or "", ".ssh", "authorized_keys")
                self.host.remove_file(key_path)
            return True
        except Exception:
            self.plugin_log.write("authorized_keys rollback failed for %s:\n%s" % (account.get("username"), traceback.format_exc()))
            return False

    def _keys_contain_fingerprint(self, account, fingerprint):
        state = self.host.inspect_key_file(account)
        if state.get("issues"):
            return None
        parsed = parse_authorized_keys(state.get("text") or "")
        return any(item["fingerprint"] == fingerprint for item in parsed["keys"])

    def _add_key_locked(self, account, username, parsed_key, ctx, now):
        state = self._key_state_or_raise(account)
        existing = parse_authorized_keys(state.get("text") or "")
        fingerprint = parsed_key["fingerprint"]
        if any(item["fingerprint"] == fingerprint for item in existing["keys"]):
            raise AppError("CONFLICT", "该公钥已存在于 authorized_keys 中", {"fingerprint": fingerprint})
        warnings = list(state.get("warnings") or [])
        previous_exists = bool(state.get("exists"))
        if previous_exists:
            self._create_key_backup(username, state.get("text") or "", now)
        new_text = append_key_text(state.get("text") or "", parsed_key["line"])
        self.host.write_key_file(account, new_text)
        if not self._keys_contain_fingerprint(account, fingerprint):
            restored = self._restore_keys_after_failure(account, state, previous_exists)
            if restored:
                raise AppError("COMMAND_FAILED", "写入公钥后校验失败，已恢复原文件")
            raise AppError("PARTIAL", "写入公钥后校验失败且恢复失败，请立即手工检查 authorized_keys", {"manual_check": True})
        added_at = int(now)
        try:
            self.store.set_key_meta(username, fingerprint, added_at, ctx.get("actor", "system"), parsed_key.get("comment") or "")
        except Exception:
            warnings.append("公钥已生效，但插件备注/添加时间写入失败")
            self.plugin_log.write("key metadata write failed for %s" % username)
        key_view = {
            "fingerprint": fingerprint,
            "type": parsed_key["type"],
            "comment": parsed_key.get("comment") or "",
            "public_key": parsed_key["public_key"],
            "options_present": False,
            "duplicate_count": 1,
            "managed": True,
            "added_at": added_at,
            "added_at_text": self._fmt(added_at),
            "supported": True,
        }
        return key_view, warnings

    def keys_list(self, params, ctx):
        username = validate_username(params.text("username", required=True, max_len=32, field="username"))
        account = self._load_key_account(username)
        state = self.host.inspect_key_file(account)
        parsed = parse_authorized_keys(state.get("text") or "") if state.get("exists") and not state.get("issues") else {"keys": [], "unrecognized": 0}
        metadata = {}
        try:
            metadata = self.store.get_key_meta_map(username)
        except Exception:
            metadata = {}
        grouped = {}
        order = []
        for item in parsed.get("keys") or []:
            fingerprint = item["fingerprint"]
            if fingerprint not in grouped:
                meta = metadata.get(fingerprint) or {}
                added_at = meta.get("added_at")
                grouped[fingerprint] = {
                    "fingerprint": fingerprint,
                    "type": item["type"],
                    "comment": item.get("comment") or "",
                    "public_key": item["public_key"],
                    "options_present": bool(item.get("options_present")),
                    "duplicate_count": 1,
                    "managed": bool(meta),
                    "added_at": int(added_at) if added_at else None,
                    "added_at_text": self._fmt(added_at) if added_at else "",
                    "supported": bool(item.get("supported")),
                }
                order.append(fingerprint)
            else:
                entry = grouped[fingerprint]
                entry["duplicate_count"] += 1
                entry["options_present"] = entry["options_present"] or bool(item.get("options_present"))
                entry["supported"] = entry["supported"] or bool(item.get("supported"))
                if not entry["comment"] and item.get("comment"):
                    entry["comment"] = item.get("comment")
        warnings = list(state.get("warnings") or [])
        if parsed.get("unrecognized"):
            warnings.append("authorized_keys 中有 %d 行无法识别，已原样保留" % parsed["unrecognized"])
        return {
            "username": username,
            "path": "~/.ssh/authorized_keys",
            "exists": bool(state.get("exists")),
            "keys": [grouped[fp] for fp in order],
            "issues": list(state.get("issues") or []),
            "warnings": warnings,
            "can_edit": not bool(state.get("issues")),
        }

    def keys_add(self, params, ctx):
        username = validate_username(params.text("username", required=True, max_len=32, field="username"))
        raw_key = params.text("public_key", default="", max_len=8192)
        confirm_username = params.text("confirm_username", default="", max_len=64)

        def operation():
            account = self._load_key_account(username)
            self._require_root_confirm(account, confirm_username)
            parsed_key = parse_public_key_for_add(self.host, raw_key)
            key_view, warnings = self._add_key_locked(account, username, parsed_key, ctx, self._now())
            data = {"username": username, "added": key_view, "warnings": warnings}
            return data, "为账号 %s 添加公钥 %s" % (username, key_view["fingerprint"])

        return self._run_mutation(ctx, "key.add", username, operation)

    def keys_remove(self, params, ctx):
        username = validate_username(params.text("username", required=True, max_len=32, field="username"))
        fingerprint = validate_fingerprint(params.text("fingerprint", required=True, max_len=128, field="fingerprint"))
        confirm_username = params.text("confirm_username", default="", max_len=64)

        def operation():
            account = self._load_key_account(username)
            self._require_root_confirm(account, confirm_username)
            state = self._key_state_or_raise(account)
            parsed = parse_authorized_keys(state.get("text") or "")
            matches = [item for item in parsed["keys"] if item["fingerprint"] == fingerprint]
            if not matches:
                raise AppError("NOT_FOUND", "未在 authorized_keys 中找到该指纹的公钥", {"fingerprint": fingerprint})
            warnings = list(state.get("warnings") or [])
            previous_exists = bool(state.get("exists"))
            self._create_key_backup(username, state.get("text") or "", self._now())
            new_text, removed = remove_fingerprint_text(state.get("text") or "", fingerprint)
            self.host.write_key_file(account, new_text)
            if self._keys_contain_fingerprint(account, fingerprint) is not False:
                restored = self._restore_keys_after_failure(account, state, previous_exists)
                if restored:
                    raise AppError("COMMAND_FAILED", "删除公钥后校验失败，已恢复原文件")
                raise AppError("PARTIAL", "删除公钥后校验失败且恢复失败，请立即手工检查 authorized_keys", {"manual_check": True})
            try:
                self.store.delete_key_meta(username, fingerprint)
            except Exception:
                warnings.append("公钥已删除，但插件备注清理失败")
            data = {"username": username, "removed": removed, "fingerprint": fingerprint, "warnings": warnings}
            return data, "从账号 %s 删除公钥 %s（%d 条）" % (username, fingerprint, removed)

        return self._run_mutation(ctx, "key.remove", username, operation)

    def keys_backups(self, params, ctx):
        username = validate_username(params.text("username", required=True, max_len=32, field="username"))
        self._load_key_account(username)
        _, ids = self._key_backup_ids(username)
        directory = self.paths.user_backup_dir(username)
        items = []
        for backup_id in ids:
            try:
                text = self.host.read_private_file(os.path.join(directory, backup_id))
                if text is None:
                    continue
                try:
                    created = time.mktime(time.strptime(backup_id[:15], "%Y%m%d-%H%M%S"))
                except ValueError:
                    created = 0
                key_count = len(parse_authorized_keys(text)["keys"])
                items.append({
                    "id": backup_id,
                    "created_at": int(created),
                    "created_at_text": self._fmt(created) if created else "",
                    "size": len(text.encode("utf-8")),
                    "key_count": key_count,
                })
            except AppError:
                continue
        return {"username": username, "items": items, "retention": KEY_BACKUP_RETENTION}

    def keys_restore(self, params, ctx):
        username = validate_username(params.text("username", required=True, max_len=32, field="username"))
        backup_id = params.text("backup_id", required=True, max_len=64, field="backup_id")
        confirm_username = params.text("confirm_username", default="", max_len=64)
        if not BACKUP_ID_RE.match(backup_id):
            raise AppError("VALIDATION_ERROR", "备份标识格式不正确", {"field": "backup_id"})

        def operation():
            account = self._load_key_account(username)
            self._require_root_confirm(account, confirm_username)
            directory = self.paths.user_backup_dir(username)
            backup_text = self.host.read_private_file(os.path.join(directory, backup_id))
            if backup_text is None:
                raise AppError("NOT_FOUND", "备份不存在或已被清理，请刷新备份列表")
            state = self._key_state_or_raise(account)
            warnings = list(state.get("warnings") or [])
            previous_exists = bool(state.get("exists"))
            if previous_exists:
                self._create_key_backup(username, state.get("text") or "", self._now(), protect_ids=[backup_id])
            self.host.write_key_file(account, backup_text)
            after = self.host.inspect_key_file(account)
            if after.get("issues") or (after.get("text") or "") != backup_text:
                restored = self._restore_keys_after_failure(account, state, previous_exists)
                if restored:
                    raise AppError("COMMAND_FAILED", "恢复备份后校验失败，已恢复操作前的文件")
                raise AppError("PARTIAL", "恢复备份后校验失败且回滚失败，请立即手工检查 authorized_keys", {"manual_check": True})
            key_count = len(parse_authorized_keys(backup_text)["keys"])
            data = {"username": username, "restored": {"id": backup_id, "key_count": key_count}, "warnings": warnings}
            return data, "从备份 %s 恢复账号 %s 的公钥（%d 把）" % (backup_id, username, key_count)

        return self._run_mutation(ctx, "key.restore", username, operation)

    # -------------------------------------------------------------- logs
    def _make_log_reader(self):
        if self.log_reader_factory is not None:
            return self.log_reader_factory(self.host)
        return LogReader(self.host)

    def _log_filters(self, params):
        range_key = params.choice("range", tuple(RANGE_MAP.keys()), "24h")
        label, seconds = RANGE_MAP[range_key]
        status = params.choice("status", LOG_STATUSES, "all")
        user = params.text("user", default="", max_len=64)
        keyword = clean_search(params.get("keyword", ""))
        raw_ip = params.text("ip", default="", max_len=64)
        if has_control_chars(user) or has_control_chars(keyword):
            raise AppError("VALIDATION_ERROR", "筛选条件不能包含控制字符")
        ip = validate_ip_filter(raw_ip)
        return {
            "range": range_key, "label": label, "seconds": seconds, "status": status,
            "user": user, "ip": ip, "keyword": keyword,
        }

    def _normalise_source(self, source):
        base = {
            "kind": "none", "available": False, "label": "登录日志不可用", "files": [], "notes": [],
            "lines_scanned": 0, "parse_errors": 0,
            "generated_at": int(self._now()),
        }
        if isinstance(source, dict):
            base.update(source)
        if not isinstance(base.get("files"), list):
            base["files"] = []
        if not isinstance(base.get("notes"), list):
            base["notes"] = []
        return base

    def _normalise_event_ips(self, events):
        result = []
        for event in events or []:
            item = dict(event)
            ip_text = str(item.get("ip") or "")
            try:
                item["ip"] = str(ipaddress.ip_address(ip_text))
            except ValueError:
                pass
            result.append(item)
        return result

    def _format_log_item(self, event):
        ts = float(event.get("ts", 0) or 0)
        try:
            port = int(event.get("port", 0) or 0)
        except (TypeError, ValueError):
            port = 0
        try:
            repeat = max(1, int(event.get("repeat", 1) or 1))
        except (TypeError, ValueError):
            repeat = 1
        return {
            "ts": ts,
            "time": self._fmt(ts),
            "status": event.get("status") if event.get("status") in ("success", "failed") else "failed",
            "user": str(event.get("user") or ""),
            "ip": str(event.get("ip") or ""),
            "port": port,
            "auth": str(event.get("auth") or ""),
            "invalid_user": bool(event.get("invalid_user")),
            "repeat": repeat,
            "fingerprint": str(event.get("fingerprint") or ""),
            "raw": str(event.get("raw") or ""),
        }

    def _query_logs(self, filters, page, page_size):
        reader = self._make_log_reader()
        collected = reader.collect(filters["seconds"])
        events = self._normalise_event_ips(collected.get("events") or [])
        source = self._normalise_source(collected.get("source"))
        scope = apply_filters(events, filters["user"], filters["ip"], filters["keyword"])
        stats = summarize(scope)
        top_ips = top_failed(scope, "ip", 5)
        top_users = top_failed(scope, "user", 5)
        if filters["status"] == "all":
            filtered = scope
        else:
            filtered = [event for event in scope if event.get("status") == filters["status"]]
        sliced = slice_page(filtered, page, page_size)
        time_ctx = self._time_context()
        return {
            "items": [self._format_log_item(event) for event in sliced["items"]],
            "total_rows": int(sliced["total"]),
            "page": int(sliced["page"]),
            "page_size": int(sliced["page_size"]),
            "stats": stats,
            "top_ips": top_ips,
            "top_users": top_users,
            "window": {
                "range": filters["range"], "label": filters["label"],
                "since": int(collected.get("since", 0)), "until": int(collected.get("until", 0)),
                "timezone": time_ctx["timezone"], "offset_seconds": time_ctx["offset_seconds"],
            },
            "source": source,
        }

    def logs_query(self, params, ctx):
        filters = self._log_filters(params)
        page = params.integer("page", 1, 1, 100000)
        page_size = params.integer("page_size", 50, 1, 100)
        if page_size not in PAGE_SIZES:
            raise AppError("VALIDATION_ERROR", "每页数量只支持 20、50 或 100", {"field": "page_size"})
        return self._query_logs(filters, page, page_size)

    def logs_export(self, params, ctx):
        filters = self._log_filters(params)
        reader = self._make_log_reader()
        collected = reader.collect(filters["seconds"])
        events = self._normalise_event_ips(collected.get("events") or [])
        source = self._normalise_source(collected.get("source"))
        if not source.get("available") and not events:
            note = (source.get("notes") or ["当前没有可读取的 SSH 登录日志"])[0]
            raise AppError("UNSUPPORTED", note)
        scope = apply_filters(events, filters["user"], filters["ip"], filters["keyword"])
        if filters["status"] != "all":
            scope = [event for event in scope if event.get("status") == filters["status"]]
        content = "\ufeff" + to_csv(scope, time_formatter=lambda ts: self._fmt(ts))
        now = self._now()
        filename = "ssh-login-" + time.strftime("%Y%m%d-%H%M%S", time.localtime(now)) + ".csv"
        return {
            "filename": filename,
            "content": content,
            "row_count": len(scope),
        }

    # ------------------------------------------------------------- audit
    def audit_list(self, params, ctx):
        page = params.integer("page", 1, 1, 100000)
        page_size = params.integer("page_size", 20, 1, 100)
        if page_size not in PAGE_SIZES:
            raise AppError("VALIDATION_ERROR", "每页数量只支持 20、50 或 100", {"field": "page_size"})
        keyword = clean_search(params.get("keyword", ""))
        total, rows = self.store.list_audit(page, page_size, keyword)
        items = []
        for row in rows:
            items.append({
                "id": row["id"],
                "ts": row["ts"],
                "time": self._fmt(row["ts"]),
                "actor": row["actor"],
                "client_ip": row["client_ip"],
                "action": row["action"],
                "action_label": ACTION_LABELS.get(row["action"], row["action"]),
                "target": row["target"],
                "result": row["result"],
                "result_label": RESULT_LABELS.get(row["result"], row["result"]),
                "message": row["message"],
            })
        return {"items": items, "total": total, "page": page, "page_size": page_size, "retention_days": AUDIT_DAYS}


OPS = {
    "meta.get": "meta_get",
    "dashboard.get": "dashboard_get",
    "accounts.list": "accounts_list",
    "accounts.detail": "accounts_detail",
    "accounts.create": "accounts_create",
    "accounts.set_password": "accounts_set_password",
    "accounts.lock_password": "accounts_lock_password",
    "accounts.unlock_password": "accounts_unlock_password",
    "accounts.set_shell": "accounts_set_shell",
    "accounts.delete": "accounts_delete",
    "keys.list": "keys_list",
    "keys.add": "keys_add",
    "keys.remove": "keys_remove",
    "keys.backups": "keys_backups",
    "keys.restore": "keys_restore",
    "logs.query": "logs_query",
    "logs.export": "logs_export",
    "audit.list": "audit_list",
}
