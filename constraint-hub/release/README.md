# Constraint Hub 正式发布门禁

正式发布目录只允许包含以下内容：

```text
release-root/
  runtime/
  rollback-runtime/
  candidate-validation-evidence.json
  release-approval.json
  release-proof.json
  rollback-registry.json
```

可信公钥配置必须位于发布目录之外，并由调用方通过 `--trusted-keys` 显式指定。发布目录不得携带或覆盖信任根。

## 验证

```powershell
node constraint-hub/release/verify-formal-release.mjs `
  --release-root <release-root> `
  --trusted-keys <trusted-keys.json>
```

也可由 stdio MCP 直接加载：

```powershell
node constraint-hub/mcp/stdio-server.mjs `
  --formal-release-root <release-root> `
  --trusted-keys <trusted-keys.json>
```

只有以下条件全部满足时，MCP 才返回 `formalRelease=true`：

1. 当前运行包和回退运行包的文件清单、逐文件哈希、聚合哈希及规则关系均有效；
2. 当前运行包仅包含 `published` 规则，并声明 `signed` 和 `Ed25519`；
3. 候选证据满足软件 `0/0`、检查器单测至少 `27/0`、硬件 `86 Markdown、68/0`；
4. 人工批准同时绑定权威包、已验证候选和最终运行包哈希，且未过期；
5. 回退登记绑定一个内容不同、可实际加载的回退运行包；
6. 发布证明绑定证据、批准、回退登记和两个运行包；
7. Ed25519 签名来自外部可信公钥配置中的有效、未撤销密钥。

签名字节是 `release-proof.json` 中 `payload` 对象的规范 JSON（对象键排序、UTF-8、末尾无额外换行）。实现导出的 `releaseSigningPayload()` 与 `canonicalJson()` 用于发布工具生成相同字节。私钥必须由独立的离线发布流程持有；Constraint Hub 不生成、不读取、不保存私钥。

当前仓库只提供失败关闭的发布验证与运行门禁，不自动批准发布，也不把候选规则自动提升为 `published`。正式运行包、批准和签名必须来自独立审核后的发布流程。
