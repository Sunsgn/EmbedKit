# AI CLI 重启后无法连接工程目录：修复与恢复说明

## 结论摘要

Local Agent 重启后，AI CLI 的首次探测可能暂时失败。旧实现会缓存这次失败结果，后续点击“重试连接”仍复用失效缓存，因此持续提示：

```text
Selected AI CLI is unavailable (INVALID_REQUEST)
```

提交 `9f733be` 已修复该问题：创建工程会话时，如果缓存显示所选 CLI 不可用，Local Agent 会重新探测一次；如果仍不可用，则返回明确的 `AI_CLI_TOOL_MISSING`，不再笼统归类为 `INVALID_REQUEST`。

## 用户恢复步骤

1. 更新到包含提交 `9f733be` 的 Local Agent。
2. 完全退出旧 Local Agent，确认旧进程已经停止。
3. 启动新版 Local Agent。
4. 在“AI 助手”中确认所选本机 AI CLI 显示为可用。
5. 返回“工程中心”，打开原工程并重新连接。
6. 发送一条只读测试消息，例如“列出当前工程顶层目录并说明依据”。
7. 确认回复来自当前工程目录后，再执行分析或修改任务。

如果仍显示 `AI_CLI_TOOL_MISSING`，应检查 CLI 安装和 Local Agent 的启动环境；无需删除工程档案、历史会话或重新导入源码。

## 状态分类

| 分类 | 当前结论 | 依据 | 建议 |
|---|---|---|---|
| 已验证结论 | 会话创建此前会复用启动时缓存的 CLI 不可用结果 | 修复前的 `createSession` 只在缓存为空时探测 | 使用包含 `9f733be` 的新版 Agent |
| 已验证结论 | 连接重试现在会对不可用的所选 CLI 再探测一次 | `proxy/server/ai-cli-service.js` 的会话创建逻辑 | 重启 Agent 后直接重试工程连接 |
| 已验证结论 | 持续不可用现在返回 `AI_CLI_TOOL_MISSING`、HTTP 404、可恢复状态 | 自动化错误分类测试 | 按工具缺失方向检查，不再按无效请求排查 |
| 基于证据的推断 | 用户报告的“系统重启后持续失败”与失效探测缓存路径高度吻合 | 报错文本与源码抛出点一致，重试行为与缓存逻辑一致 | 先升级复测，再判断是否还有 PATH 问题 |
| 未知项 | 用户机器上的所选 CLI 是否仍能被新版 Agent 实际找到 | 尚未取得用户机器的工具扫描结果与 Agent 启动环境 | 按“后续验证”采集本机证据 |
| 未知项 | Local Agent 是否通过旧快捷方式或旧便携包启动 | 当前没有实际进程路径和版本信息 | 核对 Agent 页面版本与实际启动文件 |

## 修复前后对比

| 对比项 | 修复前 | 修复后 | 依据 | 建议 |
|---|---|---|---|---|
| 启动时 CLI 瞬时不可用 | 缓存不可用状态 | 保留探测结果，但连接时允许复探 | `createSession` 修复 | 更新 Local Agent |
| 用户点击重新连接 | 继续读取失效缓存 | 强制重新解析命令并执行版本探测 | 瞬时失败回归测试 | 可直接重试，不必删除工程 |
| CLI 确实未安装或不可见 | `INVALID_REQUEST` | `AI_CLI_TOOL_MISSING` | 持续不可用回归测试 | 检查 PATH、命令入口和 Agent 版本 |
| 工程历史数据 | 不参与 CLI 探测 | 不修改工程档案和历史证据 | 修复仅涉及 Agent 工具检测服务 | 不要通过清空项目数据规避错误 |

## 已验证实现

修复位置：

- `proxy/server/ai-cli-service.js`：会话创建发现所选工具不可用时重新扫描；仍失败时返回结构化错误。
- `proxy/server/ai-cli-service.test.js`：覆盖“首次探测失败、第二次恢复”和“复探后仍不可用”两条路径。

Git 检查点：

```text
9f733be fix(agent): rescan AI CLI when reconnecting
```

已执行验证：

```text
node --test proxy/server/ai-cli-service.test.js
# 40 passed, 0 failed

node --test proxy/proxy.test.js
# 49 passed, 0 failed

cd frontend
npm run build
# production build passed

npm run verify:pages
# GitHub Pages build verified
```

## 后续验证

### 1. 确认 CLI 在用户终端可用

根据 AI 助手中选择的工具执行对应命令：

```powershell
codex --version
claude --version
opencode --version
```

只需执行实际选择的那一个命令。命令应正常退出并输出版本；不要在日志或报告中粘贴 API Key、令牌或完整敏感配置。

### 2. 确认新版 Agent 已生效

在 Local Agent 页面记录：

- Agent 版本；
- 实际启动文件位置；
- 所选 CLI 名称和探测版本；
- 重试后的结构化错误码；
- 发生时间。

若仍显示旧的 `INVALID_REQUEST`，说明当前运行的 Agent 很可能尚未包含提交 `9f733be`。若显示 `AI_CLI_TOOL_MISSING`，说明新版错误分类已经生效，应继续检查 Agent 进程可见的 PATH 和 CLI 命令入口。

### 3. 验证工程目录对话

连接成功后执行只读任务，并保留以下证据：

- 工程稳定标识；
- 当前目录的脱敏显示名称；
- 所选 CLI 及声明模型；
- CLI 实际返回的模型信息，无法取得时记录为“未知”；
- 消息时间和回复；
- 任一源码位置跳转结果。

## 边界与失败处理

- 自动复探只解决启动阶段的暂时不可用，不会伪造工具可用状态。
- CLI 未安装、命令入口损坏或 Agent 进程看不到 PATH 时，复探仍会失败并返回 `AI_CLI_TOOL_MISSING`。
- 修复不会删除或改写工程档案、源码清单、历史会话、分析报告和测试结果。
- 完整 API Key、令牌和密码不得写入工程报告或故障日志。
- 本文记录的是本地修复和自动化验证；用户机器上的真实 CLI 连接结果仍需按上述步骤验收。
