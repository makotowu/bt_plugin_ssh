# SSH 管理中心 · UI 预览与自检（仅开发用）

这个目录**不随插件发布包分发**，也不会被宝塔面板加载。它提供：

- 一套与真实接口契约一致的零依赖 Node mock 后端；
- 一个本地静态服务，可直接在普通浏览器里打开完整插件界面；
- 一个基于 Chrome DevTools Protocol 的界面自检脚本（不需要 npm 安装 puppeteer/playwright）；
- "shots/" 中由自检脚本生成的 1240×860、760×700、深色主题与宝塔 layer 载入回归截图，便于评审。

> mock 只使用内存里的假账号、假公钥、假日志。它不会执行任何系统命令，也不会修改本机账号、文件或宝塔面板。

## 启动预览

在仓库根目录执行（预览服务需要 Node.js 18+；运行 CDP 自检需要 Node.js 22+）：

~~~bash
node tests/ui/mock-server.mjs
~~~

然后打开 http://127.0.0.1:8787/ 。默认只监听 127.0.0.1。换端口：

~~~powershell
# PowerShell
$env:SSHC_MOCK_PORT = "8790"; node tests/ui/mock-server.mjs
~~~

~~~bash
# bash
SSHC_MOCK_PORT=8790 node tests/ui/mock-server.mjs
~~~

页面地址是 "/ssh_center/index.html" 的同一份片段，外面只套了一个 100% 高度的 HTML 包装；真实面板里则由 layer 提供容器。静态资源从插件的 "static/" 原样提供。

## 宝塔风格与主题

- 插件入口依次加载面板的 `/static/css/style.css`、插件内的 `theme-follow.css`（参考宝塔官方主题跟随模块）、`app.css` 与 `bt-panel.css`；`theme-follow.js` 注册 `--btp-primary*` / `--btp-radius-*`，使界面跟随面板主题色、圆角与 `html.dark`。
- 预览服务把 `/static/css/style.css` 映射为 `tests/ui/panel-preview.css`：这只是 `--el-*` 变量的轻量替身，便于在普通浏览器里看到接近面板的配色；不是宝塔完整面板 CSS，真实字体、弹出层级和样式覆盖仍以面板内为准。
- 在地址后加 `&theme=dark`（例如 `/?scenario=normal&theme=dark`）可让预览包装给 `<html>` 加上 `.dark` 与 `data-theme="dark"`，用于检查深色主题；不加时为浅色。
- 视觉参考宝塔面板的 Element Plus 组件、浅色侧栏与主题跟随/深色模式设计。
- 文案原则：页头只用标题与操作表达任务，不设解释性副标题/眉题；不放置整页常驻提示条与重复统计/建议面板；抽屉与面板中的重复说明移除，让字段、分组和按钮位置承担解释。安全影响只在不可逆操作的确认弹窗、一次性密码提示、表单校验，以及真实的空/错状态中出现。

## 宝塔 layer 载入回归

- 打开 `/layer-harness`：预览服务从宝塔面板参考资源读取真实 `jquery-2.2.4.min.js` 与 `layer/layer.js`，用 `layer.open({type:1, area:"700px", content: <插件原始 index.html>})` 载入插件，并在 `success` 回调里复刻 `software.js` 的行为：当 layer 高度小于窗口时，执行 `removeAttr("style")` 清掉 `.layui-layer-content` 的内联高度。
- 这正是真实面板白屏的复现条件：插件根节点若只依赖 `height:100%`，在父级高度为 auto 时内部绝对定位的 `.sc-app` 会塌成 0。修复方案是 `bt-panel.css` 给插件所在的 layer 加尺寸类并用 CSS 固定布局，`index.html` 的 fit 脚本只识别包含 `#ssh-center-app` 的 `.layui-layer-page` 并加类，根节点还有 `min-height` 与 JS 高度兜底。
- harness 页面同时预置 `window.vite_public_request_token = "harness-csrf-token"` 并包装 `window.fetch`，用来验证插件接口请求确已携带 `x-http-token`。面板自带的 jQuery 会由 `bt.ajaxSetup` 注入该头，而插件使用 fetch，必须自己补齐；否则真实面板返回 `INIT_CSRF_ERR`（“权限认证失败”）。
- 预览服务按顺序查找 `SSHC_PANEL_STATIC`、`../../../BaoTa/BTPanel/static` 与 `../../BaoTa/BTPanel/static`。仓库不随附宝塔面板的 jQuery/layer 资源；找不到时 `/vendor/*` 返回 404，自检脚本会自动跳过 layer 段落（其余断言继续运行），不影响插件直连预览与真实面板使用。可用 `SSHC_PANEL_STATIC` 指向本机宝塔面板 static 目录以启用 layer 回归。

## 场景切换

在页面地址后加 "?scenario=<名称>" 即可切换。场景会写入 Cookie，之后的接口请求都使用该场景；切换场景或刷新页面会重置该场景对应的假数据状态。

| 场景 | 地址 | 用来检查什么 |
| --- | --- | --- |
| 正常 | /?scenario=normal | 完整数据：8 个账号（root、alice、deploy、ops、backup 以及 daemon、www、nobody 系统账号）、公钥、备份、成功/失败/重复/IPv6/无效用户日志 |
| 空数据 | /?scenario=empty | 没有账号、没有登录记录时的空态与下一步操作；统计为 0 |
| 降级 | /?scenario=degraded | 无法读取 sshd 状态/配置、日志来源不可用；概览与登录日志的降级提示，其余接口仍正常 |
| 日志错误 | /?scenario=logs-error | 登录日志接口返回错误时的错误态与重试；概览的登录摘要降级为不可用 |
| 慢响应 | /?scenario=slow | 所有接口延迟约 900ms，用于观察骨架/按钮加载态与重复点击防护 |
| 全部出错 | /?scenario=api-error | 所有接口返回模拟 INTERNAL 错误时的错误态与重试 |

接口模拟要点：

- 账号列表支持搜索、状态筛选（全部 / 可登录 Shell / 已禁用 / 已锁定 / 未设密码 / 无公钥）与分页；
- 新建账号会按规则校验用户名、密码、Shell 与公钥，生成只显示一次的 20 位密码；
- 设置密码在账号为“已锁定 / 未设置 / 空密码”时返回 CONFLICT 与 details.requires_unlock_confirmation，前端必须让用户确认后才能重试；
- 锁定/解锁、修改/禁用/恢复 Shell、删除账号（要求输入用户名）都会改变 mock 内存状态并写入操作记录；
- Root 账号在 mock 中受保护：不能删除、修改 Shell、禁用、锁定/解锁；重置 Root 密码、添加/删除 Root 公钥都需要携带 confirm_username = "root"；
- 公钥添加会校验单行类型与 base64 形状，拒绝重复指纹；删除按指纹移除；备份保留最近 5 份并支持恢复；
- 日志查询按 1h/24h/7d/30d、成功/失败、账号、IP、关键字过滤；统计与热点按“结果筛选前”的范围计算，重复消息按次数计；导出包含当前筛选的全部记录并带 UTF-8 BOM；
- 日志来源不可用、错误响应均与 "docs/api-contract.md" 对齐。

## 界面自检

先启动预览服务，再在另一个终端执行（需要 Node.js 22+ 以使用内置 WebSocket，以及本机可用的 Chrome 或 Edge；可用 CHROME_BIN 指定浏览器路径）：

~~~bash
node tests/ui/check-ui.mjs
~~~

脚本通过 CDP 驱动真实 Chrome 无头窗口，不安装额外 npm 包。当前覆盖：

1. 概览加载、SSHD 服务、账号构成与登录概览（并断言不再渲染重复的“观察与提示”和统计卡）；
2. 账号列表（包含 daemon、www、nobody 等系统账号）、账号抽屉；
3. 禁用/恢复登录 Shell、生成新密码（关闭后不再保留在页面）、锁定/解锁密码、非法公钥提示、添加并删除公钥；
4. 新建账号 → 一次性初始密码 → 删除账号（未输入用户名时按钮禁用）；
5. 未设置密码的 ops 账号：第一次设置密码被要求确认，勾选确认后才成功；
6. Root 账号：不出现删除、禁用、改 Shell、锁定/解锁按钮；重置密码与添加/删除公钥均要求输入 root 确认；
7. 登录日志：成功/失败筛选、点击热点 IP 联动筛选、重置、展开原始日志、切换 7 天范围、CSV 导出提示；
8. 操作记录的加载、目标账号与动作展示；
9. 完整日志场景：断言概览不显示“仅部分数据”、登录日志不显示“仅统计已读取部分”或读取上限提示；并覆盖空数据、降级、日志错误、全部出错四种场景；
10. 宝塔风格断言：`BTPanelTheme` 已加载、品牌横幅隐藏、侧边菜单为浅色、选中项使用主题色、卡片圆角 ≤ 6px、按钮高度 28–34px、标题字号 16–20px；
11. 深色主题断言：`?theme=dark` 下 `html.dark` 生效、侧边栏变为深色、`BTPanelTheme.isDark()` 返回 true，并截图 `overview-dark-1240.png`；
12. 宝塔 layer 回归：`/layer-harness` 中真实 `layer.open` 载入插件并清理内联样式后，layer 尺寸类存在、内容区/根节点/应用区高度不塌陷、侧边菜单可见、视图区可内部滚动、右上角关闭按钮完整可见且可点击、接口请求携带 `x-http-token`、全程无浏览器错误，并截图 `layer-harness-1240.png`；
13. 760×700 窄屏导航、无页面级横向溢出、账号表格无需横向滚动即可看到操作列、抽屉不超过视口、登录日志布局；
14. 收集所有 console.error 与未捕获异常，任何一项都会让脚本以非 0 退出。

本地有宝塔面板参考资源时，自检通过输出“断言通过 75 项，失败 0 项”；没有该资源时自动跳过 7 项 layer 断言，输出“断言通过 68 项，失败 0 项”。失败时会输出断言信息与页面文本片段，并在 "tests/ui/shots/failure.png" 保留现场截图。

可选环境变量：

| 变量 | 说明 |
| --- | --- |
| SSHC_MOCK_URL | 预览服务地址，默认 http://127.0.0.1:8787 |
| CHROME_BIN | Chrome/Edge 可执行文件路径；不设置时尝试常见安装位置 |
| SSHC_SHOT_DIR | 截图输出目录，默认 "tests/ui/shots" |
| SSHC_PANEL_STATIC | 宝塔面板参考 static 目录，用于启用 `/layer-harness` 与 layer 回归断言 |

截图在每次成功/失败后覆盖写入 "tests/ui/shots/"，包括正常、空数据、降级、错误、窄屏、弹层、深色主题与 layer 载入回归状态。截图前会等待 420ms，避免记录入场动画的中间帧。找不到浏览器时脚本会提示并跳过，不算失败；但本次交付的自查结果以实际运行输出为准。

## 目录

~~~text
tests/ui/
  mock-backend.mjs    # MockCenter：全部 op 与内存假数据、场景
  mock-server.mjs     # 预览 HTTP 服务：/、/static/**、/plugin、/layer-harness、/raw-index、/vendor/*
  panel-preview.css   # 预览用面板 --el-* 变量替身（非完整面板 CSS）
  check-ui.mjs        # CDP 自检脚本（含宝塔风格、深色主题与 layer 载入回归断言）
  README.md
  shots/              # 自检产生的截图（仅开发证据，不随 zip 发布）
~~~

## 手工检查建议

- 正常场景：逐个打开四个视图，检查加载、空、错误状态与焦点可见性；用 Tab 走一遍新建账号和删除账号弹层，Esc 应只关闭最上层弹层。
- 在账号抽屉里禁用 SSH 登录后，确认抽屉、表格与操作记录都更新，且确认框明确说明“不影响已登录会话”。
- 在登录日志切换到“失败”后点击热点 IP，确认账号/IP/关键字输入框回显、重置按钮出现；重置后恢复全部结果。
- 窄屏窗口将宽度拖到 760px 左右；表格横向滚动只应发生在日志表格内部，不应让整个视图区出现横向滚动条。

## 已知边界

- mock 的校验是接近真实契约的简化实现：不执行 useradd、chpasswd、usermod 等系统命令，不做真实私钥/公钥密码学校验，也不模拟并发锁、完整日志读取与缓存失效；这些由 Python 单元测试与 Linux 集成测试负责。
- 预览本身不包含真实宝塔登录态与完整面板样式；`panel-preview.css` 只是变量替身，`/layer-harness` 用宝塔面板参考资源里的 jQuery/layer.js 模拟 `layer.open` 与 `software.js` 的样式清理，但不能完全等价于线上面板的主题管理器、字体回退与弹层层级；真实面板内仍需导入冒烟确认。
- 自检脚本的截图来自 Windows 上的无头 Chrome；不同操作系统字体会略有差异。
