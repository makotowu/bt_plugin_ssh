# SSH 管理中心（ssh_center）

[![CI](https://github.com/makotowu/bt_plugin_ssh/actions/workflows/ci.yml/badge.svg)](https://github.com/makotowu/bt_plugin_ssh/actions/workflows/ci.yml)
[![GitHub release](https://img.shields.io/github/v/release/makotowu/bt_plugin_ssh?label=release)](https://github.com/makotowu/bt_plugin_ssh/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Python](https://img.shields.io/badge/Python-3.7%2B-blue.svg)](https://www.python.org/)

面向宝塔 Linux 面板的第三方社区开源插件：在面板内管理本机 SSH 账号与公钥，并查看、筛选和导出 SSH 登录日志。它不修改 `sshd_config`，不保存私钥或明文密码，卸载也不会改动任何系统账号或公钥。

> 本项目不是宝塔官方插件，与宝塔官方无隶属、合作或背书关系。

## 界面预览

| 概览 | 账号管理 |
| --- | --- |
| ![概览](docs/assets/overview.png) | ![账号管理](docs/assets/accounts.png) |
| **登录日志** | **宝塔 layer 弹窗** |
| ![登录日志](docs/assets/logs.png) | ![layer 弹窗](docs/assets/layer.png) |

## 功能

- **概览**：只读展示 SSHD 服务状态、监听端口与生效的密码/公钥/Root 登录配置；可管理账号数、24 小时登录成功/失败次数与失败 Top IP/账号。
- **账号管理**：列出本机 `/etc/passwd` 中全部账号（包括 root 与系统账号）；创建账号（生成密码、自定义密码、仅公钥）；设置/重置密码、锁定/解锁密码、修改登录 Shell、禁用/恢复 SSH 登录、删除账号。
- **公钥管理**：查看和删除 `~/.ssh/authorized_keys` 中的公钥（SHA-256 指纹），添加单行 OpenSSH 公钥；删除/恢复前自动备份，每个账号保留最近 5 份。
- **登录日志**：完整读取 `/var/log/auth.log`、`/var/log/secure` 及其全部轮转文件（含 `.gz`），文件没有 SSH 事件时回退到 `journalctl`；在所选时间范围的完整结果上筛选（1 小时/24 小时/7 天/30 天、成功/失败、账号、IP、关键字）、分页、15 秒自动刷新和 CSV 导出。
- **操作记录**：记录插件执行的成功、部分成功和失败变更，包括面板操作人、来源 IP、动作、目标账号与说明；不记录密码、私钥或完整公钥内容。

## 界面与主题

- 界面按宝塔插件原生风格实现：浅灰侧边菜单（选中项使用面板主题色）、白色内容区、1px 细边框、4px 小圆角与 12–14px 紧凑字号；按钮、输入框、标签、表格、分页与对话框对齐 Element Plus。
- 入口 `index.html` 先加载面板自身的 `/static/css/style.css` 取得 `--el-*` 变量，再加载主题跟随模块 `theme-follow.css` / `theme-follow.js`，由它注册 `--btp-primary*`、`--btp-radius-*` 并跟随面板主题色、圆角与深色模式。
- 视觉覆盖集中在 `static/css/bt-panel.css`，在原有 `app.css` 之后加载；不引入外部 CDN、字体或图片资源。
- 不以说明性文案填充界面：页头只保留标题与操作；概览由 SSHD 配置、账号构成与登录概览组成；安全影响只保留在不可逆操作的确认弹窗、一次性密码提示，以及真实的空/错状态中。
- 兼容宝塔 `layer.open(type=1)` 的载入方式：插件只识别包含自身根节点的 `.layui-layer-page`，尺寸与内容区高度由 CSS 固定；右上角保留面板标准的关闭按钮，不被 layer 容器裁切。
- 接口请求手动携带宝塔的 CSRF 令牌：`x-http-token`（依次读取 `window.vite_public_request_token`、`#request_token_head`、同源父/顶层窗口与常见 meta）及 `x-cookie-token`，避免真实面板返回 `INIT_CSRF_ERR`。

## 环境要求

| 项 | 要求 |
|---|---|
| 面板 | 宝塔 Linux 面板 9.x 及以上；按 11.8.0 面板插件接口开发 |
| Python | 3.7 及以上，仅使用标准库，无 pip 依赖 |
| 系统 | 使用 OpenSSH 与 shadow-utils 的 Linux 发行版（Debian/Ubuntu、RHEL/CentOS/Rocky/Alma 等）；仅处理 `/etc/passwd` 与 `/etc/shadow` 中的本地账号 |
| 必需命令 | `useradd`、`usermod`、`userdel`、`chpasswd`、`chage`、`ssh-keygen`、`ps` |
| 可选命令 | `sshd`（读取生效配置）、`systemctl`、`journalctl`（日志回退）、`pgrep` |
| 权限 | 面板后端进程需要以 root 运行，才能读取 `/etc/shadow`、修改账号与 `authorized_keys` |
| 网络 | 运行时不访问外网，不加载 CDN 资源，无新增监听端口 |

## 安装

### 下载发布包（推荐）

从 [GitHub Releases](https://github.com/makotowu/bt_plugin_ssh/releases/latest) 下载 `ssh_center-<版本>.zip` 与同名 `.sha256`，校验后进入：

1. 宝塔面板 → 软件商店 → 第三方应用 → 导入插件，上传 zip；
2. 安装后从插件列表打开。

```bash
sha256sum -c ssh_center-1.0.0.zip.sha256
```

### 从源码构建

```bash
python tools/build.py
# 产物：dist/ssh_center-<版本>.zip 与 dist/ssh_center-<版本>.zip.sha256
```

也可以在 Linux 上把运行文件放到 `/www/server/panel/plugin/ssh_center/` 后执行 `bash install.sh install`（插件标识与安装目录名仍是 `ssh_center`，仓库目录名为 `bt_plugin_ssh`）。安装脚本只校验环境、同步运行文件并创建 `data/` 目录，不会创建、修改或删除任何 Linux 账号、公钥、Shell 或 sshd 配置。构建包只包含运行文件和 README，不包含 `tests/`、`tools/`、`docs/`、`data/`。

## 账号与公钥规则

- 管理范围为 `/etc/passwd` 中全部本地账号，包括 UID 小于 `UID_MIN` 的系统账号与 `nobody`/`nfsnobody`；列表按 UID 排序，可按账号名/备注搜索与状态筛选。
- 新用户名需匹配 `^[a-z_][a-z0-9_-]{0,31}$` 且不是保留名；创建时使用 `useradd -m -U -s <shell>` 建立家目录与同名主组。至少提供生成密码、自定义密码或一个公钥之一；任一步失败会尝试删除本次新建的账号。
- 自定义密码为 12–128 个字符，不能含空字符或换行，不能与用户名相同；密码只经标准输入交给 `chpasswd`，不会进入命令行参数、审计或插件日志。生成密码为 20 位随机字符，只在创建/重置的当次响应中显示，关闭后无法再取回。
- **锁定密码不等于禁用 SSH**：锁定只影响密码认证，公钥登录与已有会话不受影响；解锁只对确有密码哈希的锁定账号开放，未设置密码的账号必须通过设置密码处理。
- **禁用 SSH 登录**通过把登录 Shell 切换为 `nologin`/`false` 实现，不改写 sshd 配置；恢复时由管理员另行选择合法登录 Shell（旧 Shell 仅作为预选记录）。禁用和锁定都不会踢下线已有会话。
- 删除账号需输入用户名确认；该账号仍有活动进程或登录会话时拒绝删除；有公钥时先备份到插件数据目录。可选择同时删除家目录与邮件（默认不删）。
- **root 保护**：root 不可删除、改 Shell、禁用或锁定/解锁；修改 root 密码或公钥需输入 `root` 确认，root 公钥变更前同样备份。除 root 外，所有账号（含系统账号与其他 UID 0 账号）均可设置密码、修改 Shell、管理公钥与删除；操作前请确认不会影响系统服务。
- 公钥仅接受不带 options 的单行 OpenSSH 公钥（Ed25519、ECDSA、RSA ≥ 2048 位）；拒绝 DSA、证书类、安全密钥类型、带 options 的新增内容、控制字符与超长行。已有带 options 的公钥会保留原样并可查看、删除。公钥文件写入前校验家目录、拒绝符号链接与异常属主；写入通过目录文件描述符、`O_NOFOLLOW` 与原子替换完成，`.ssh` 规范为 `0700`、文件为 `0600`。
- 页面中的“可登录 Shell”只是本机事实状态；`AllowUsers`/`DenyUsers`、`Match`、PAM/2FA 等 sshd 策略仍可能限制或阻止登录。

## 登录日志口径

- 来源自动选择：优先当前日志与全部轮转文件；文件存在但没有任何 SSH 认证事件时才尝试 journald。两者都不可用时界面显示真实原因。
- 只统计 `sshd`/`sshd-session` 的 `Accepted ...` 与 `Failed ... for ...` 认证结果；invalid user、认证方式、成功后附带的密钥指纹、IPv6 均会保留；`message repeated N times` 记为一条带重复次数的记录，尝试次数按 N 计。连接关闭、PAM 辅助行等不计入。
- 每次查询与导出都完整读取所选时间范围：读取全部匹配的日志文件与轮转文件（含 `.gz`），或读取该范围内 journald 的全部 sshd 记录。没有文件数、字节数、事件数、journal 行数或导出条数上限；统计、热点、分页与 CSV 导出基于同一份完整结果，分页可遍历全部记录。读取耗时与资源占用随日志量和所选时间范围增长。
- 性能：文件日志的完整解析结果按“文件指纹（inode/size/mtime/ctime）+ 年份”在进程内复用，最多保留 1 份快照（最多 400,000 条事件）。日志未变化时，翻页、筛选、切换时间范围以及概览与日志页之间切换不会重复读取或解析；日志追加、轮转或替换后缓存自动失效并完整重读；超过缓存容量时仍完整读取，只是不缓存。journald 每次实时读取，不缓存。
- 时间范围由服务器端按当前时间计算；文本日志没有年份，解析时从新到旧推断，处理跨年与闰日。界面显示服务器本地时间。
- 统计卡与 Top IP/账号基于“时间范围 + 账号 + IP + 关键字”过滤后、结果筛选前的全部事件；结果筛选只作用于表格。
- CSV 导出沿用当前筛选与完整结果，不截取条数；带 UTF-8 BOM，对以 `=`、`+`、`-`、`@` 开头的单元格加前导单引号防止表格公式注入，并清理控制字符。

## 数据与卸载

- 运行数据位于插件目录 `data/`（目录 `0700`、文件 `0600`，不对外提供静态访问）：`ssh_center.db` 保存审计、公钥添加时间和备注、被禁用前的 Shell；`backups/keys/<username>/` 保存 `authorized_keys` 备份；`plugin.log` 保存轮转的插件错误日志。
- 审计保留 90 天且最多 20,000 条；公钥备份每个账号保留最近 5 份。插件日志不记录密码、私钥、完整公钥或登录日志原文。
- 卸载只移除 `/www/server/panel/plugin/ssh_center`，**不会**删除系统账号、家目录、`authorized_keys`、登录 Shell 或 sshd 配置；插件审计、公钥备份和 Shell 记忆会随插件目录删除。已被禁用的账号不会自动恢复。
- 所有变更由同一把文件锁串行化；单次操作失败会尽量回滚，回滚失败会明确返回“部分成功/需人工检查”，不会静默吞掉。

## 开发与测试

```bash
# 后端单元测试（仅标准库，Windows 可运行）
python -m unittest discover -s tests/python -p "test_*.py"

# JavaScript 语法检查
for f in static/js/*.js; do node --check "$f" || exit 1; done
node --check tests/ui/mock-server.mjs
node --check tests/ui/mock-backend.mjs
node --check tests/ui/check-ui.mjs

# 构建发布包（产物在 dist/）
python tools/build.py
```

后端测试使用内存 Host 适配器和临时 SQLite，覆盖账号状态机、回滚、Root 保护、公钥解析/去重/备份恢复、日志解析与来源边界、大日志与完整分页/导出、控制器包装、存储保留策略与发布说明生成。前端预览见 [`tests/ui/README.md`](tests/ui/README.md)。

### 持续集成与发布

- [`.github/workflows/ci.yml`](.github/workflows/ci.yml)：在 `main` 推送与 Pull Request 时运行后端测试、静态语法检查、安装包构建和浏览器界面自检。
- [`.github/workflows/release.yml`](.github/workflows/release.yml)：推送 `v*` 标签后自动运行测试、校验版本号、构建 `ssh_center-<版本>.zip`、从 [`CHANGELOG.md`](CHANGELOG.md) 提取对应版本的更新内容、从本版本提交中解析贡献者，并创建 GitHub Release 与附件。
- 发布前请参考 [`CONTRIBUTING.md`](CONTRIBUTING.md) 的版本与变更日志流程。

### 验证状态

- 后端单元测试全部通过（仅标准库与内存 Host）；CI 在 Python 3.9 与 3.13 上运行。
- 浏览器自检在本地完整环境中为 75 项断言，覆盖四个视图、账号/密码/公钥流程、Root 保护、日志筛选与热点联动、完整日志无截断提示、空/降级/错误场景、窄屏、深色主题、宝塔 layer 容器与关闭按钮可见性、CSRF 请求头。没有随仓库提供宝塔面板参考资源时，自动跳过 layer 段落，仍通过 68 项断言。
- 在 Debian 13 + 宝塔面板测试主机上执行 `tests/live/smoke_linux.py --yes --ssh`，真实验证了账号创建/密码设置、公钥写入与权限、公钥 SSH 登录、公钥备份恢复、密码锁定/解锁、Shell 禁用/恢复、账号删除与清理；测试账号和临时文件均已清理。
- 已在真实宝塔面板中人工验证导入插件、layer 页面打开与登录日志查询。

自动化测试不能覆盖所有面板版本与发行版，以下项目仍建议在一次性测试环境中回归：

- `install.sh install/check/uninstall` 的实机执行（CI 只做 `bash -n` 语法检查）；
- 真实 `secure`/journald 来源、轮转 `.gz` 与 CSV 在表格软件中的渲染；
- 带 options 的现有 `authorized_keys` 读写，以及 root 账号的密码/公钥操作；
- 卸载后确认账号、公钥与 `sshd_config` 未被卸载脚本修改。

## 已知限制

- 不管理 sudo 权限、附加组、配额、家目录文件、SFTP、防火墙或登录封禁；不生成、保存或找回私钥；不修改 sshd 配置和端口。
- 仅支持本地 passwd/shadow 账号，不处理 LDAP/SSSD 等目录账号，也不支持非 shadow-utils 系统。
- 认不出的日志行（例如非标准 SSH 日志格式）不会计入成功/失败；日志按所选时间范围完整读取，不设人为上限，范围越大耗时与资源占用越高。
- 不终止活动会话；删除账号要求先让该用户退出登录并停止其进程。
- 系统账号（如 `daemon`、`www-data`、`nobody`）也会显示并可管理，删除或修改前请确认不会破坏系统服务与定时任务。

## 参与贡献

欢迎提交 Issue 与 Pull Request。开始前请阅读 [`CONTRIBUTING.md`](CONTRIBUTING.md) 与 [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)。

- 提交缺陷：使用 Bug Report 模板，附上面板版本、插件版本、系统信息与复现步骤；请勿在 Issue 中粘贴真实密码、私钥或未脱敏日志。
- 提交功能：先开 Issue 说明使用场景，再提交聚焦的 PR。
- 安全漏洞：请勿公开披露，按 [`SECURITY.md`](SECURITY.md) 私下报告。

## 许可证

本项目以 [MIT License](LICENSE) 开源。

## 目录结构

```text
.
├── .github/            CI、标签发布、Issue/PR 模板与 Dependabot
├── docs/               API 契约与 README 截图
├── sshcenter/          领域逻辑、Host 适配、SQLite、日志解析/来源
├── static/             本地 CSS/JS，无外网资源
├── tests/              后端单元测试、UI mock 预览、真实主机冒烟测试
├── tools/              图标生成、构建与发布说明脚本
├── index.html          插件入口（由宝塔 layer 载入）
├── ssh_center_main.py  宝塔插件控制器（插件标识仍为 ssh_center）
├── info.json  install.sh  icon.png  README.md  CHANGELOG.md  LICENSE
└── ...
```
