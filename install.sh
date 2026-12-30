#!/bin/bash
# SSH 管理中心（ssh_center）安装脚本
# 用法：bash install.sh install|update|uninstall|check
# 安装/卸载不会创建、修改或删除任何 Linux 账号、公钥、Shell 或 sshd 配置。
set -u
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH
PANEL_ROOT="${BT_PANEL_ROOT:-/www/server/panel}"
PLUGIN_ID="ssh_center"
PLUGIN_DIR="${PANEL_ROOT}/plugin/${PLUGIN_ID}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

log() { echo "$*"; }
fail() { echo "失败: $*" >&2; exit 1; }

find_python() {
    if [ -x "${PANEL_ROOT}/pyenv/bin/python3" ]; then
        echo "${PANEL_ROOT}/pyenv/bin/python3"
    elif command -v python3 >/dev/null 2>&1; then
        command -v python3
    elif command -v python >/dev/null 2>&1; then
        command -v python
    else
        echo ""
    fi
}

check() {
    [ "$(uname -s 2>/dev/null)" = "Linux" ] || fail "本插件仅支持 Linux 面板"
    [ -d "${PANEL_ROOT}/plugin" ] || fail "未找到宝塔面板插件目录：${PANEL_ROOT}/plugin"
    local py
    py="$(find_python)"
    [ -n "${py}" ] || fail "未找到 Python 3.7 或更高版本"
    "${py}" -c "import sys; sys.exit(0 if sys.version_info >= (3, 7) else 1)" || fail "需要 Python 3.7 或更高版本"
    for item in info.json install.sh icon.png index.html ssh_center_main.py README.md sshcenter static; do
        [ -e "${SCRIPT_DIR}/${item}" ] || fail "插件文件不完整：缺少 ${item}"
    done
    local cmd missing=""
    for cmd in useradd usermod userdel chpasswd chage ssh-keygen ps; do
        command -v "${cmd}" >/dev/null 2>&1 || missing="${missing} ${cmd}"
    done
    [ -z "${missing}" ] || fail "缺少必需的系统命令：${missing# }（请安装 shadow-utils / openssh-client / procps）"
    command -v sshd >/dev/null 2>&1 || log "提示: 未找到 sshd 命令，SSHD 概览将不可用，账号与登录日志功能仍可使用"
    command -v journalctl >/dev/null 2>&1 || log "提示: 未找到 journalctl，将在系统日志文件不可用时无法回退到 journald"
    log "环境检查通过（Python $("${py}" -c 'import sys; print(".".join(map(str, sys.version_info[:3])))')）"
}

sync_runtime() {
    # BT 导入插件时文件已经在目标目录；在仓库目录直接执行安装时，把运行文件同步到插件目录，绝不覆盖 data/。
    [ "${SCRIPT_DIR}" = "${PLUGIN_DIR}" ] && return 0
    mkdir -p "${PLUGIN_DIR}" || fail "无法创建插件目录 ${PLUGIN_DIR}"
    for item in info.json install.sh icon.png index.html README.md ssh_center_main.py; do
        [ -f "${SCRIPT_DIR}/${item}" ] && cp -a "${SCRIPT_DIR}/${item}" "${PLUGIN_DIR}/${item}" || return 1
    done
    for dir in sshcenter static; do
        mkdir -p "${PLUGIN_DIR}/${dir}" || return 1
        cp -a "${SCRIPT_DIR}/${dir}/." "${PLUGIN_DIR}/${dir}/" || return 1
    done
    return 0
}

prepare_data() {
    mkdir -p "${PLUGIN_DIR}/data/tmp" "${PLUGIN_DIR}/data/backups/keys" || fail "无法创建插件数据目录"
    chmod 700 "${PLUGIN_DIR}/data" "${PLUGIN_DIR}/data/tmp" "${PLUGIN_DIR}/data/backups" "${PLUGIN_DIR}/data/backups/keys" 2>/dev/null || true
    if [ -f "${PLUGIN_DIR}/data/ssh_center.db" ]; then
        chmod 600 "${PLUGIN_DIR}/data/ssh_center.db" 2>/dev/null || true
    fi
    if [ -f "${PLUGIN_DIR}/data/plugin.log" ]; then
        chmod 600 "${PLUGIN_DIR}/data/plugin.log" 2>/dev/null || true
    fi
}

install_plugin() {
    check || exit 1
    sync_runtime || fail "复制插件运行文件失败"
    prepare_data
    chmod 755 "${PLUGIN_DIR}/install.sh" 2>/dev/null || true
    log "SSH 管理中心已安装到 ${PLUGIN_DIR}"
    log "未修改任何系统账号、公钥、Shell 或 sshd 配置；审计与备份保存在插件 data/ 目录。"
}

uninstall_plugin() {
    [ "${PLUGIN_DIR}" = "${PANEL_ROOT}/plugin/${PLUGIN_ID}" ] || fail "非法的卸载路径"
    if [ -d "${PLUGIN_DIR}" ]; then
        rm -rf -- "${PLUGIN_DIR}" || fail "移除插件目录失败"
    fi
    log "已移除 SSH 管理中心插件文件（含插件审计、公钥备份与 Shell 记忆）。"
    log "系统账号、家目录、authorized_keys、登录 Shell 与 sshd 配置均未被修改；已被禁用的账号不会自动恢复。"
}

case "${1:-}" in
    install|update)
        install_plugin
        ;;
    uninstall)
        uninstall_plugin
        ;;
    check)
        check
        ;;
    *)
        echo "用法: bash install.sh install|update|uninstall|check"
        exit 1
        ;;
esac

