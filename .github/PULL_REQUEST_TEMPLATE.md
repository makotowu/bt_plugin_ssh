## 改动说明

<!-- 说明为什么需要这项改动，以及用户会看到什么变化。 -->

## 验证

- [ ] `python -m unittest discover -s tests/python -p "test_*.py"`
- [ ] `node --check` / `bash -n install.sh`（如涉及）
- [ ] `node tests/ui/check-ui.mjs`（如涉及界面）
- [ ] `python tools/build.py`

## 检查项

- [ ] 已更新 `CHANGELOG.md` 的 `Unreleased`（或说明无需更新）
- [ ] 已同步 `README.md` / `docs/api-contract.md` / `tests/ui/README.md`（如涉及）
- [ ] 未引入 pip 依赖、CDN 资源或新的监听端口
- [ ] 未修改 `sshd_config`，未提交密码、私钥、token 或敏感日志
- [ ] 涉及账号/公钥的操作保留了回滚、审计与 Root 保护

## 关联 Issue

<!-- 例如 Closes #123 -->
