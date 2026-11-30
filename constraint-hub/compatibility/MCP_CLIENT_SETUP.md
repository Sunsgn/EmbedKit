# Constraint Hub MCP 客户端接入

## 当前边界

当前服务是本机只读 stdio MCP。推荐使用 `--full-candidate-root` 从已固定的98文件/86 Markdown权威基线构建全部25条已审核稳定规则；`--authoritative-root` 保留为十条代表性迁移回归模式。两种模式都不修改权威目录，不读取用户工程，也不执行脚本、项目修改、硬件操作或发布审批。

每个工具响应的 `_meta.constraintHubBoundary` 都会明确返回：

```json
{
  "mode": "full-candidate-preview",
  "readOnly": true,
  "formalRelease": false
}
```

因此，候选预览适合验证 AI 接入、路由和 Token 预算，不能替代完整约束包、人工审核、软件/硬件验证或正式授权。不要为这些工具启用无人值守自动批准。

## 路径

下列示例假设仓库位于 `D:/python/EmbedKit`。Windows 配置文件中建议使用正斜杠，避免反斜杠转义问题。服务脚本为：

```text
D:/python/EmbedKit/constraint-hub/mcp/stdio-server.mjs
```

权威约束目录为：

```text
D:/python/EmbedKit/docs/嵌入式开发/V6.0_本地启动包/out/最终版/AI嵌入式全栈开发约束
```

## Codex

在需要使用该服务的项目级 `.codex/config.toml` 或用户配置中加入：

```toml
[mcp_servers.embedkit_constraints]
enabled = true
transport = "stdio"
command = "node"
args = [
  "D:/python/EmbedKit/constraint-hub/mcp/stdio-server.mjs",
  "--full-candidate-root",
  "D:/python/EmbedKit/docs/嵌入式开发/V6.0_本地启动包/out/最终版/AI嵌入式全栈开发约束"
]
```

本格式已由本机 `codex-cli 0.172.0` 的一次性配置探针验证。不同版本若拒绝 `transport` 字段，可按该版本的 MCP 配置说明省略该字段；`command` 和 `args` 保持不变。不要使用 `--ignore-user-config`，否则可能绕过已有网关登录。

## Claude Code

可在项目根目录 `.mcp.json` 中加入：

```json
{
  "mcpServers": {
    "embedkit_constraints": {
      "type": "stdio",
      "command": "node",
      "args": [
        "D:/python/EmbedKit/constraint-hub/mcp/stdio-server.mjs",
        "--full-candidate-root",
        "D:/python/EmbedKit/docs/嵌入式开发/V6.0_本地启动包/out/最终版/AI嵌入式全栈开发约束"
      ]
    }
  }
}
```

如果客户端版本使用命令行管理 MCP，应把同一 `node` 命令和参数注册为本地 stdio 服务，并保持项目级作用域。

## Gemini CLI

可在项目级 `.gemini/settings.json` 的 `mcpServers` 中加入：

```json
{
  "mcpServers": {
    "embedkit_constraints": {
      "command": "node",
      "args": [
        "D:/python/EmbedKit/constraint-hub/mcp/stdio-server.mjs",
        "--full-candidate-root",
        "D:/python/EmbedKit/docs/嵌入式开发/V6.0_本地启动包/out/最终版/AI嵌入式全栈开发约束"
      ],
      "timeout": 30000,
      "trust": false
    }
  }
}
```

## 推荐调用顺序

首次接入：

1. 调用 `constraints_package_status`，确认包版本、规则数和边界元数据。
2. 调用 `constraints_begin_task`，传入实际任务、专业、平台和预算档位。
3. 先使用首屏压缩规则卡；只有需要原文条款时才调用 `constraints_get_rule_details`。
4. 仅在 `nextCursor` 非空时调用 `constraints_get_task_page`。
5. 任务结束后调用 `constraints_close_task` 释放内存会话。

节省 Token 时使用 `economy` 预算，不重复请求已返回的规则详情，并让 AI 在开始修改前列出 `matchedRuleIds`、`requiredGate` 和未知项。约束响应是开发输入，不等于已经满足门禁；调用方仍需按项目 `AGENTS.md` 完成方案、审核、测试和 Git 检查点。

## 停用与卸载

停止当前 AI 会话或禁用/删除对应的 `embedkit_constraints` 客户端配置即可。服务没有常驻进程、数据库或写入状态；stdin 关闭后会清理本次候选预览临时目录。

## 切换到正式签名发布包

只有在完整规则迁移、审核、验证、独立批准、签名和回退包登记完成后，才把启动参数切换为：

```text
node D:/python/EmbedKit/constraint-hub/mcp/stdio-server.mjs --formal-release-root <正式发布目录> --trusted-keys <外部可信公钥配置>
```

可信公钥配置必须位于正式发布目录之外。加载器会联合核对运行包、候选验证证据、独立批准、Ed25519 发布证明和实际回退运行包；全部通过后才返回 `formalRelease=true`。普通 `--runtime-bundle` 即使包含 `published` 规则也始终返回 `formalRelease=false`，客户端不得根据路径名称或规则状态推断正式发布。
