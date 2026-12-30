#!/usr/bin/python
# coding: utf-8
# +-------------------------------------------------------------------
# | SSH 管理中心（ssh_center）—— 宝塔面板插件控制器
# | 入口：POST /plugin?action=a&name=ssh_center&s=api
# +-------------------------------------------------------------------
"""Thin panel controller. All privileged work lives in sshcenter.service."""
import json
import os
import sys
import time
import traceback

_PLUGIN_DIR = os.path.dirname(os.path.abspath(__file__))
if _PLUGIN_DIR not in sys.path:
    sys.path.insert(0, _PLUGIN_DIR)

try:
    if "/www/server/panel/class" not in sys.path:
        sys.path.append("/www/server/panel/class")
    import public  # type: ignore
except Exception:
    public = None

from sshcenter import __version__
from sshcenter.errors import AppError, fail, ok
from sshcenter.host import RealHost
from sshcenter.paths import Paths
from sshcenter.pluginlog import PluginLog
from sshcenter.service import Service
from sshcenter.store import Store

MAX_PARAMS_BYTES = 64 * 1024


def _field(get, key, default=None):
    if get is None:
        return default
    if isinstance(get, dict):
        return get.get(key, default)
    try:
        return getattr(get, key)
    except Exception:
        try:
            return get[key]
        except Exception:
            return default


def _parse_params(get):
    raw = _field(get, "params", None)
    if raw is None or raw == "":
        return {}
    if isinstance(raw, dict):
        return raw
    if not isinstance(raw, str):
        raise AppError("VALIDATION_ERROR", "请求参数格式不正确")
    if len(raw.encode("utf-8", "ignore")) > MAX_PARAMS_BYTES:
        raise AppError("VALIDATION_ERROR", "请求参数过大")
    try:
        data = json.loads(raw)
    except ValueError:
        raise AppError("VALIDATION_ERROR", "请求参数不是合法的 JSON")
    if not isinstance(data, dict):
        raise AppError("VALIDATION_ERROR", "请求参数格式不正确")
    return data


class ssh_center_main(object):
    def __init__(self):
        self.public = public

    def _require_post(self):
        try:
            from flask import has_request_context, request
        except Exception:
            return
        try:
            if has_request_context() and request.method != "POST":
                raise AppError("VALIDATION_ERROR", "请通过 POST 调用插件接口")
        except AppError:
            raise
        except Exception:
            return

    def _actor_and_ip(self):
        actor = "system"
        client_ip = "-"
        try:
            from BTPanel import session
            value = session.get("username") if hasattr(session, "get") else None
            if value:
                actor = str(value)
        except Exception:
            pass
        try:
            getter = getattr(self.public, "GetClientIp", None) if self.public is not None else None
            if callable(getter):
                client_ip = str(getter() or "-")
        except Exception:
            pass
        return actor, client_ip

    def _panel_logger(self):
        if self.public is None:
            return None
        writer = getattr(self.public, "WriteLog", None)
        if not callable(writer):
            return None
        def write(message):
            writer("SSH管理中心", message)
        return write

    def _make_service(self):
        paths = Paths()
        paths.ensure()
        logger = PluginLog(paths)
        host = RealHost(paths)
        store = Store(paths)
        return Service(host, paths, store, logger=logger, panel_logger=self._panel_logger())

    def api(self, get):
        try:
            self._require_post()
            op = _field(get, "op", "")
            if not isinstance(op, str) or not op:
                raise AppError("VALIDATION_ERROR", "缺少操作名称")
            params = _parse_params(get)
            service = self._make_service()
            actor, client_ip = self._actor_and_ip()
            return ok(service.handle(op, params, actor=actor, client_ip=client_ip))
        except AppError as exc:
            return fail(exc.code, exc.message, exc.details)
        except Exception:
            try:
                PluginLog(Paths()).write(traceback.format_exc())
            except Exception:
                pass
            return fail("INTERNAL", "内部错误，请查看插件日志后重试")

    def index(self, get=None):
        return ok({
            "plugin": {"name": "ssh_center", "title": "SSH 管理中心", "version": __version__},
            "server": {"now": int(time.time())},
        })


__plugin_name__ = "ssh_center"

