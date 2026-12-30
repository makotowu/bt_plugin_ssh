# -*- coding: utf-8 -*-
"""Read-only SSHD status and effective configuration."""

from .errors import AppError


def _first_line(text):
    for line in (text or "").splitlines():
        line = line.strip()
        if line:
            return line[:200]
    return ""


def get_sshd_status(host):
    notes = []
    error = ""
    state = "unknown"
    unit = ""
    has_sshd = host.command_exists("sshd")
    if host.command_exists("systemctl"):
        inactive_unit = ""
        for candidate in ("sshd", "ssh"):
            try:
                result = host.run(["systemctl", "is-active", candidate], timeout=8)
            except AppError as exc:
                notes.append("无法通过 systemctl 查询 %s：%s" % (candidate, exc.message))
                continue
            value = (result.stdout or "").strip().splitlines()
            value = value[0].strip() if value else ""
            if value in ("active", "activating", "reloading"):
                state = "active"
                unit = candidate
                break
            if value in ("inactive", "failed", "deactivating") and not inactive_unit:
                inactive_unit = candidate
        if state != "active" and inactive_unit:
            state = "inactive"
            unit = inactive_unit
        elif state != "active":
            notes.append("systemd 未报告 sshd/ssh 服务的活动状态")
    else:
        notes.append("系统没有 systemctl，改为检查 sshd 进程")
    if state != "active" and host.command_exists("pgrep"):
        try:
            result = host.run(["pgrep", "-x", "sshd"], timeout=8)
        except AppError as exc:
            notes.append("无法检查 sshd 进程：%s" % exc.message)
        else:
            if result.rc == 0 and (result.stdout or "").strip():
                state = "active"
                unit = unit or ""
            elif state == "unknown":
                state = "inactive" if has_sshd else "unavailable"
    elif state != "active" and not has_sshd:
        state = "unavailable"
    if not has_sshd:
        notes.append("系统缺少 sshd 可执行文件，无法读取生效配置")
    settings = None
    ports = []
    if has_sshd:
        try:
            result = host.run(["sshd", "-T"], timeout=10)
        except AppError as exc:
            error = exc.message
        else:
            if result.rc == 0:
                raw_settings = {}
                for line in (result.stdout or "").splitlines():
                    parts = line.strip().split(None, 1)
                    if len(parts) != 2:
                        continue
                    key, value = parts[0].lower(), parts[1].strip()
                    if key == "port":
                        try:
                            port = int(value)
                        except ValueError:
                            continue
                        if 1 <= port <= 65535 and port not in ports:
                            ports.append(port)
                    elif key in ("passwordauthentication", "permitrootlogin",
                                 "pubkeyauthentication", "kbdinteractiveauthentication"):
                        raw_settings[key] = value.lower()
                settings = {
                    "password_authentication": raw_settings.get("passwordauthentication", ""),
                    "permit_root_login": raw_settings.get("permitrootlogin", ""),
                    "pubkey_authentication": raw_settings.get("pubkeyauthentication", ""),
                    "keyboard_interactive": raw_settings.get("kbdinteractiveauthentication", ""),
                }
                if not ports:
                    notes.append("`sshd -T` 未返回监听端口")
            else:
                error = "无法读取生效的 sshd 配置：%s" % (_first_line(result.stderr) or "sshd -T 返回错误")
    if state == "unavailable":
        available = False
    else:
        available = bool(settings is not None or state in ("active", "inactive"))
    return {
        "available": available,
        "state": state,
        "unit": unit,
        "ports": ports,
        "settings": settings,
        "notes": notes,
        "error": error,
    }

