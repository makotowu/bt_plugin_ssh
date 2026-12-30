# SSH 管理中心 API 契约（前后端与日志模块共用）

所有业务调用均为 POST `/plugin?action=a&name=ssh_center&s=api`，表单字段 `op` 与 `params`（JSON 字符串）。响应统一为：

```json
{"status": true, "msg": "", "data": {}}
{"status": false, "msg": "面向用户的说明", "data": {"code": "CONFLICT", "details": {}}}
```

错误码：VALIDATION_ERROR、NOT_FOUND、CONFLICT、FORBIDDEN、UNSUPPORTED、BUSY、PARTIAL、INTERNAL。PARTIAL 表示部分步骤已生效，前端必须刷新当前数据并显示 msg。

## 操作与参数

| op | params | data |
|---|---|---|
| meta.get | {} | `{plugin:{name,title,version}, server:{now,timezone,offset_seconds}, ranges:[{key,label,seconds}], page_sizes:[20,50,100], limits:{audit_retention_days}}` |
| dashboard.get | {} | 见下方 Dashboard |
| accounts.list | `{search?,filter?,page?,page_size?}` | `{items:[Account],total,page,page_size,uid_min}` |
| accounts.detail | `{username}` | `{account:Account,shell_options:{login,nologin,all},notes:[string]}` |
| accounts.create | `{username,shell,password_mode:"none"|"generate"|"custom",password?,force_change?,public_key?}` | `{account:Account,generated_password?,key_added,warnings:[]}` |
| accounts.set_password | `{username,password_mode:"generate"|"custom",password?,force_change?,confirm_unlock?,confirm_username?}` | `{account:Account,generated_password?,warnings:[]}` |
| accounts.lock_password | `{username}` | `{account:Account}` |
| accounts.unlock_password | `{username}` | `{account:Account,warnings:[]}` |
| accounts.set_shell | `{username,shell}` | `{account:Account}` |
| accounts.delete | `{username,remove_home?,confirm_username}` | `{username,home_removed,backup_created,warnings:[]}` |
| keys.list | `{username}` | 见下方 Keys |
| keys.add | `{username,public_key,confirm_username?}` | `{username,added:Key,warnings:[]}` |
| keys.remove | `{username,fingerprint,confirm_username?}` | `{username,removed,fingerprint,warnings:[]}` |
| keys.backups | `{username}` | `{username,items:[{id,created_at,created_at_text,size,key_count}],retention:5}` |
| keys.restore | `{username,backup_id,confirm_username?}` | `{username,restored:{id,key_count},warnings:[]}` |
| logs.query | `{range,status,user?,ip?,keyword?,page?,page_size?}` | 见下方 Logs |
| logs.export | `{range,status,user?,ip?,keyword?}` | `{filename,content,row_count}`，content 为带 UTF-8 BOM 的 CSV 文本，包含当前筛选下的全部记录 |
| audit.list | `{page?,page_size?,keyword?}` | `{items:[AuditItem],total,page,page_size,retention_days}` |

`filter` 取值：all、ssh（有可登录 Shell）、disabled（Shell 已禁用）、locked（密码已锁定）、nopassword（未设置/无可用密码）、nokey（无公钥）。默认 all。`page_size` 为 20/50/100，默认 20；日志默认 50。

## 对象

Account：
```json
{
  "username": "alice", "uid": 1001, "gid": 1001, "gecos": "", "home": "/home/alice", "shell": "/bin/bash",
  "is_root": false, "ssh_shell": true, "password_state": "set",
  "key_count": 2, "previous_shell": "",
  "capabilities": {
    "reset_password": true, "lock_password": true, "unlock_password": false,
    "change_shell": true, "manage_keys": true, "delete": true,
    "require_confirm_username": false
  }
}
```
`password_state`: set（已设置可用密码）、locked（有哈希但已锁定）、unset（未设置/无可用密码）、empty（空密码）、unknown。SSH 页面把 `ssh_shell` 表述为“可登录 Shell / 已禁用登录 Shell”，不表述为“一定能 SSH 登录”。`accounts.list` 返回 `/etc/passwd` 中全部本地账号（包括系统账号与 `nobody`），按 UID、用户名排序；`uid_min` 仅作为兼容字段保留。root 的 capabilities 为：reset_password=true、manage_keys=true、require_confirm_username=true，其余为 false；除 root 外，所有账号均支持 reset_password、manage_keys、change_shell、delete，锁定/解锁密码按当前密码状态返回。

Key：
```json
{
  "fingerprint": "SHA256:...", "type": "ssh-ed25519", "comment": "laptop",
  "public_key": "ssh-ed25519 AAAA...", "options_present": false,
  "duplicate_count": 1, "managed": true, "added_at": 1767000000,
  "added_at_text": "2026-12-30 10:00:00", "supported": true
}
```
`keys.list` 返回 `{username,path:"~/.ssh/authorized_keys",exists,keys:[Key],issues:[string],warnings:[string],can_edit:boolean}`。issues 为阻断写入的问题（符号链接、属主异常、路径异常、文件过大等）；warnings 为非阻断但需展示的问题（权限过宽等）。`managed` 只表示由本插件添加过。root 的 keys.add/remove/restore 必须携带 `confirm_username:"root"`。

LogItem：
```json
{
  "ts": 1767000000.0, "time": "2026-12-30 10:00:00", "status": "success",
  "user": "alice", "ip": "203.0.113.5", "port": 52222, "auth": "publickey",
  "invalid_user": false, "repeat": 1, "fingerprint": "SHA256:...", "raw": "原始日志行"
}
```
`logs.query` 返回：
```json
{
  "items": [LogItem], "total_rows": 12, "page": 1, "page_size": 50,
  "stats": {"success_attempts": 3, "failed_attempts": 5, "total_attempts": 8},
  "top_ips": [{"ip": "203.0.113.5", "count": 4}], "top_users": [{"user": "root", "count": 4}],
  "window": {"range": "24h", "label": "最近 24 小时", "since": 1766913600, "until": 1767000000, "timezone": "CST", "offset_seconds": 28800},
  "source": {"kind": "file", "available": true, "label": "系统日志文件（auth.log）", "files": ["auth.log"], "notes": [], "lines_scanned": 100, "parse_errors": 0, "generated_at": 1767000000}
}
```
统计口径：时间范围 + 账号/IP/关键字的过滤后、结果筛选前的全部事件；重复次数计入尝试次数。表格再按 status 筛选并分页。`range` 为 1h/24h/7d/30d；`status` 为 all/success/failed。来源不可用时仍返回 status=true、items=[]、`source.available=false` 与 notes 中的原因。日志读取不设文件数、字节数、事件数或 journal 行数上限，`total_rows` 为完整结果数量，分页与导出可覆盖全部记录。

AuditItem：
```json
{
  "id": 1, "ts": 1767000000, "time": "2026-12-30 10:00:00", "actor": "admin",
  "client_ip": "192.0.2.10", "action": "account.create", "action_label": "创建账号",
  "target": "alice", "result": "success", "result_label": "成功", "message": "已创建账号 alice"
}
```
result 为 success/partial/failed。

## Dashboard
```json
{
  "sshd": {"available": true, "state": "active", "unit": "sshd", "ports": [22],
           "settings": {"password_authentication": "yes", "permit_root_login": "prohibit-password", "pubkey_authentication": "yes", "keyboard_interactive": "yes"},
           "notes": [], "error": ""},
  "accounts": {"total": 3, "ssh_shell": 2, "disabled_shell": 1, "password_set": 2, "password_locked": 0, "no_key": 2},
  "logins": {"available": true, "label": "最近 24 小时", "success_attempts": 3, "failed_attempts": 5, "total_attempts": 8,
             "top_ips": [{"ip": "203.0.113.5", "count": 4}], "top_users": [{"user": "root", "count": 4}], "source": {}}
}
```
`sshd.settings` 在无法读取 `sshd -T` 时为 null，state 为 active/inactive/unknown/unavailable。logins 在日志不可用时 available=false 并提供 notes。

## 日志模块内部接口（供后端集成）

`sshcenter/logparse.py` 只做纯逻辑：
- `parse_message(message)` → `None` 或 `{status,user,ip,port,auth,invalid_user,repeat,fingerprint}`。
- `parse_syslog_line(line, upper_dt)` → `None` 或 `(naive_dt, event_dict, raw)`，用于无年份 syslog；按传入的“更新一条记录时间”推断年份。`parse_iso_line(line)` → `None` 或 `(epoch, event_dict, raw)`。事件 dict 含上述字段及 `ts`。
- `apply_filters(events, user="", ip="", keyword="")`、`slice_page(...)`、`summarize(events)`、`top_failed(events, field, limit=5)`、`to_csv(events, time_formatter)`。

`sshcenter/logsource.py`：`LogReader(host, log_dir="/var/log", journal_timeout=30, now_fn=None)`，方法 `collect(range_seconds)` 返回 `{"events":[...newest first...], "source": SourceMeta, "since": int, "until": int}`。它负责文件/轮转/.gz/journalctl 的自动选择与完整读取：读取全部匹配文件，journalctl 不限制行数；不访问 SQLite、不写日志。文件日志的解析结果会在进程内按文件指纹缓存（最多 1 份快照、400,000 条事件），文件变化自动失效；缓存只加速读取，不改变完整返回结果。`host.run(argv, input_text=None, timeout=20)` 返回带 `rc/stdout/stderr` 的对象；`host.command_exists(name)` 返回 bool。
