# 更新日志

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的格式，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

发布新版本时，GitHub Actions 会从本文件提取对应版本的条目作为 Release 说明，并自动附上该版本的贡献者。

## [Unreleased]

## [1.0.0] - 2026-12-30

首个公开版本。

### 新增

- 宝塔面板原生风格界面：概览、账号管理、登录日志、操作记录四个视图，支持浅色/深色主题与面板主色跟随。
- 本机 Linux 账号管理：显示并管理 `/etc/passwd` 中全部账号（包含系统账号与其他 UID 0 账号）；创建账号、设置/重置密码、锁定/解锁密码、修改登录 Shell、禁用/恢复 SSH 登录、删除账号，并对 Root 账号提供额外保护。
- SSH 公钥管理：查看/添加/删除 `authorized_keys` 公钥、变更前自动备份并支持恢复。
- 登录日志：完整读取 `auth.log`/`secure` 及其全部轮转文件（含 `.gz`），无 SSH 事件时回退 systemd journal；支持时间范围、结果、账号、IP、关键字筛选与服务端分页。
- 登录日志导出：按当前筛选导出完整 CSV，带 UTF-8 BOM 与表格公式注入防护。
- 操作记录：审计账号、密码、Shell、公钥等变更及操作人、来源 IP。
- 兼容宝塔面板 layer 弹窗、CSRF 会话令牌（`x-http-token`）与深色主题。

### 修复

- 修复宝塔 layer 弹窗高度塌陷导致的白屏问题。
- 修复插件 `fetch` 请求未携带面板 CSRF 令牌导致的“权限认证失败”。
- 修复 layer 右上角关闭按钮被容器裁切的问题，保持面板标准的关闭按钮样式与位置。

### 性能

- 日志读取不再设置文件数、字节数、事件数、journal 行数或导出条数上限；全部结果参与统计、分页与导出。
- 文件日志解析结果按文件指纹缓存；日志未变化时翻页、筛选和切换视图不再重复读取。
- 优化日志解析热路径，避免对非认证日志执行无谓的正则匹配。

### 测试与发布

- 89 项后端单元测试与 75 项界面断言，覆盖大日志、分页、导出、系统账号管理、账号/公钥流程与 layer/CSRF 回归。
- 提供 GitHub Actions CI、基于 `v*` 标签的自动发布、CHANGELOG 更新说明与版本贡献者生成。
- 以 MIT License 开源。

[Unreleased]: https://github.com/makotowu/bt_plugin_ssh/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/makotowu/bt_plugin_ssh/releases/tag/v1.0.0
