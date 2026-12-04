# 依赖安全与升级基线

## 目标

EmbedKit 将浏览器生产依赖、前端开发/发布工具和 Local Agent 分开治理。安全检查不能用破坏性强制升级换取告警清零，也不能把只在构建机出现的风险描述成网页运行时风险。

## 当前基线（2026-10-12）

- 前端生产依赖、完整开发/发布依赖：`npm audit` 均为 0 项已知漏洞。
- Local Agent：除下文限定的 Ajv `$data` 单项 moderate 例外外，生产依赖无其他已知漏洞；critical/high 为 0。
- 前端锁文件中的 248 个包均包含许可证声明，共 10 类；生产树 23 个包。
- 生产代码编辑器使用 CodeMirror 6；原 Monaco/DOMPurify 依赖链因上游出现无修复版本的 critical 公告而移除。
- Vite/PostCSS 等共同依赖的 `source-map-js` 覆盖到已修复的 1.2.2。
- React Router 锁定到 7.18.5，修复 `GHSA-2rq8-3rm6-2w8f` 与 `GHSA-qhgm-jj2j-75wj`；工程中心约束接入页面不得回退到 `<7.18.5`。
- `gh-pages` 固定为 6.1.1，避开 6.2.0 以后引入且尚无修复版本的 `braces` 深层嵌套拒绝服务链。GitHub Pages 正式发布仍由 Actions 官方 Pages 工作流完成。

精确可复现版本以 `frontend/package-lock.json` 和 `proxy/package-lock.json` 为准；本文中的数量只是本次基线证据，不是永久通过条件。

## 自动门禁

在 `frontend` 执行：

```text
npm ci
npm run security:check
```

门禁会分别运行生产依赖审计和完整依赖审计：生产依赖不允许 critical/high，moderate 只有在脚本中按 GHSA 明确登记后才允许；开发/发布工具链不允许 critical/high。门禁同时检查锁文件中的许可证声明，并拒绝 AGPL、GPL、SSPL、BUSL 和 Commons Clause。MIT、BSD、0BSD 等已审查宽松许可证可以通过；未知许可证不会被静默接受，缺少声明会直接失败。

在 `proxy` 执行：

```text
npm ci
npm audit --omit=dev --audit-level=high
```

GitHub Pages 工作流会执行以上门禁。审计依赖 npm advisory 服务；网络或审计服务不可用会明确失败，不能被当作“无漏洞”。

## 升级准入

1. 先查看生产与完整审计、直接依赖变更和上游修复范围。
2. 优先采用同一主版本的正常升级；只有上游把安全版本钉死在传递依赖时才使用精确 override。
3. 不运行 `npm audit fix --force`。需要降级或主版本升级时，必须说明影响范围并运行完整回归。
4. 执行 `npm ci` 验证锁文件可复现，再运行领域测试、组件测试、lint、生产构建和 Pages 校验。
5. 新许可证、moderate 例外或仍无上游修复的风险必须单独审查，记录适用入口、攻击前提、临时缓解和复查条件；不能使用包名或动态数量作为宽泛白名单。

## 剩余边界

### Constraint Hub 验签依赖的限定例外（2026-12-01）

- 公告：`GHSA-2g4f-4pwh-qvx6`，影响 Ajv 在显式启用 `$data` 时处理恶意 Schema 的正则拒绝服务风险；当前上游审计没有可用修复版本。
- 适用入口：Local Agent 离线正式约束包验签，以及 Constraint Hub 自身的版本化 Schema 校验。便携 Agent 因此锁定 `ajv@8.17.1` 与 `ajv-formats@3.0.1`。
- 攻击前提：验证器必须启用 `$data`，并处理攻击者控制的 Schema。EmbedKit 的 `schema-validator.mjs` 使用 `new Ajv2020({ allErrors: true, strict: true })`，未启用 `$data`；Schema 固定随产品发布，导入方只能提交待校验数据，不能提交新 Schema。
- 额外限制：正式发布树最多 512 个普通文件、64 MiB、8 层目录；信任根最多 1 MiB；符号链接和特殊文件在验签前拒绝。验签在受控暂存快照上执行，失败不登记运行包。
- 复查条件：Ajv 发布不受该公告影响的稳定版本、验证器启用 `$data`、允许扩展提供 Schema，或正式包资源上限发生变化时，必须重新审核并运行完整 Constraint Hub、Local Agent 与便携打包回归。

该例外只接受上述单一 GHSA 和固定入口，不构成对 Ajv 包名、moderate 等级或未来公告的宽泛白名单。

`npm audit` 只覆盖已进入 npm advisory 数据库的依赖问题，不证明应用没有 XSS、权限越界或供应链风险。EmbedKit 仍需维持 CSP/输入校验、本地权限隔离、GitHub Actions 固定版本、真实工作流测试和定期人工复查。
