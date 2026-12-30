# 参与贡献

感谢你愿意改进 SSH 管理中心！

## 开始之前

- 提交 Bug 或功能建议前，请先搜索现有 [Issues](https://github.com/makotowu/bt_plugin_ssh/issues)。
- 安全问题不要公开提交 Issue，请阅读 [`SECURITY.md`](SECURITY.md)。
- 参与本项目即表示你同意遵守 [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)。

## 本地开发

环境：Python 3.7+（仅标准库）；运行前端 UI 自检需要 Node.js 22+ 与本机 Chrome/Edge。

```bash
python -m unittest discover -s tests/python -p "test_*.py"
bash -n install.sh
for f in static/js/*.js; do node --check "$f" || exit 1; done
node --check tests/ui/mock-server.mjs
node --check tests/ui/mock-backend.mjs
node --check tests/ui/check-ui.mjs
python tools/build.py
```

前端预览与无头浏览器自检：

```bash
# 终端 A
node tests/ui/mock-server.mjs

# 终端 B
node tests/ui/check-ui.mjs
```

UI 自检默认读取 `tests/ui/shots/` 截图；`/layer-harness` 需要宝塔面板参考资源（`BaoTa/BTPanel/static`）来加载真实的 jQuery 与 layer。资源不存在时会自动跳过 layer 段落，其余断言仍会运行。可设置 `SSHC_PANEL_STATIC` 指向面板 static 目录，例如：

```bash
SSHC_PANEL_STATIC=/path/to/BaoTa/BTPanel/static node tests/ui/mock-server.mjs
```

## 修改原则

- 后端只使用 Python 标准库，保持 Windows 单元测试可运行；不要引入 pip 依赖。
- 不修改 `sshd_config`，不新增对外监听端口，不引入 CDN 或远程字体/脚本。
- 所有影响账号、密码、Shell、公钥的操作必须有失败回滚与审计记录；不要在日志、审计或错误信息中输出密码、私钥与完整公钥。
- 保持宝塔面板原生风格与现有信息层级；确需新增说明文案时，优先通过布局、分组与控件本身表达。
- 新增或修改行为请补对应测试；修改日志口径、API、权限或兼容性时同步更新 `README.md`、`docs/api-contract.md` 或 `tests/ui/README.md`。

## 提交 Pull Request

1. 从 `main` 创建分支（例如 `feat/...`、`fix/...`、`docs/...`）；
2. 提交前运行后端测试、语法检查和（如涉及界面）`node tests/ui/check-ui.mjs`；
3. 在 `CHANGELOG.md` 的 `Unreleased` 下用一句话说明面向用户的改动；
4. 提交 PR，说明改动原因、实现方式与验证结果，并勾选 PR 模板中的检查项。

提交信息建议使用简明的动词短语，例如 `fix: 修复 layer 关闭按钮被裁切`、`feat: 支持按 IP 筛选日志`。不需要签署 CLA。

## 版本与发布流程（维护者）

版本号采用语义化版本，标签格式为 `vMAJOR.MINOR.PATCH`（例如 `v1.0.0`）。

1. 更新版本号，保持四处一致：
   - `info.json` 的 `versions`
   - `sshcenter/__init__.py` 的 `__version__`
   - `index.html` 的 `VERSION`
   - `tests/ui/mock-backend.mjs` 的 meta 版本
2. 在 `CHANGELOG.md` 中把 `Unreleased` 的内容整理到新版本标题下，格式为 `## [x.y.z] - YYYY-MM-DD`，并补充版本比较链接。
3. 运行测试并构建：`python -m unittest discover -s tests/python -p "test_*.py"`、`python tools/build.py`。
4. 提交并推送 `main`，确认 CI 通过；然后创建并推送标签：`git tag v1.0.0 && git push origin v1.0.0`。
5. 标签推送会触发 `.github/workflows/release.yml`：校验版本与标签一致、运行测试、构建 zip 与 sha256、用 `tools/release_notes.py` 从 `CHANGELOG.md` 提取本版更新内容并解析本版本贡献者，然后创建 GitHub Release 并上传附件。
6. 在 GitHub Releases 检查发布说明与附件下载正常。

发布说明由 `CHANGELOG.md` 与 git 历史自动生成，不需要手动编辑 Release 正文；如需修正说明，更新 `CHANGELOG.md` 后重新打标签。
