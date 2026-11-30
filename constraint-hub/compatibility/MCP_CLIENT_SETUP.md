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

## 最简单的使用方式（推荐）

仓库已经内置三个项目级配置。正常使用时不要编辑这些文件，也不要把配置复制到用户全局目录：

| AI工具 | 自动发现文件 | 用户需要做什么 |
|---|---|---|
| Codex | `.codex/config.toml` | 在 EmbedKit 根目录打开 Codex，首次提示时确认本项目的只读 MCP |
| Claude Code | `.mcp.json` | 在 EmbedKit 根目录打开 Claude Code，首次提示时批准 `embedkit_constraints` |
| Gemini CLI | `.gemini/settings.json` | 在 EmbedKit 根目录启动 Gemini CLI，首次提示时确认本地 MCP |

无需复制配置、无需填写安装路径、无需启动后台服务。项目配置统一调用：

```text
node constraint-hub/mcp/project-server.mjs
```

启动器会根据自身位置找到仓库内的权威约束包。AI会按任务自动调用；使用者只需正常描述任务，例如：

```text
请先使用 embedkit_constraints 获取本任务适用约束，再实施 UART DMA 驱动修改。
```

首次安全确认不能省略，这是各AI工具防止仓库静默执行本地命令的安全边界。确认的是固定的只读 Constraint Hub，不是项目修改或硬件操作授权。

### 各工具怎么打开

先在终端进入 EmbedKit 根目录，然后启动自己已经登录的 AI 工具：

```powershell
# 三选一，不需要同时运行
codex
claude
gemini
```

客户端首次显示 `embedkit_constraints` 时批准一次。之后像平常一样提需求即可，不需要先运行 MCP 命令，也不需要记住五个工具名。建议把约束要求直接写进任务：

```text
请先调用 embedkit_constraints 获取适用于本任务的软件和硬件约束，列出关键门禁与未知项，再给出方案；方案审核通过后再修改。
```

AI 会自行完成“检查包状态 → 匹配本任务规则 → 按需取详情 → 结束会话”。只有排查接入问题时，才需要查看下文的工具调用顺序。

### 怎么确认已经可用

直接向 AI 输入：

```text
只查询 embedkit_constraints 状态，告诉我 ruleCount 和 formalRelease，不要修改文件。
```

当前候选包的预期结果是 `ruleCount=25`、`formalRelease=false`。Codex 已完成真实调用验证；Claude Code 已验证项目配置可自动发现，实际调用仍要求客户端已登录并完成首次批准；Gemini CLI 配置已通过自动测试，但本机未安装 Gemini CLI，因此不把它标记为实机调用通过。

## 使用前提与快速检查

只要求本机已有 Node.js 20 或更高版本。在 EmbedKit 根目录执行以下命令可检查启动器；看到 `ready` 后按 `Ctrl+C` 退出：

```powershell
node constraint-hub/mcp/project-server.mjs
```

如果AI工具未显示 `embedkit_constraints`，依次确认 Node.js 版本、启动目录和首次批准状态，然后重启该AI工具。Claude Code 可运行 `claude mcp list` 查看自动发现状态。旧版本客户端不支持项目级自动发现时，才使用下面的手工配置。

## 手工配置（仅用于旧客户端）

下列示例使用项目相对路径。若旧客户端不支持相对路径，只把启动器展开为实际绝对路径，例如：

```text
D:/python/EmbedKit/constraint-hub/mcp/project-server.mjs
```

不再单独配置权威约束目录；启动器会自行解析。

## Codex

仓库已内置该文件。旧版或自定义安装只需保证内容如下：

```toml
[mcp_servers.embedkit_constraints]
enabled = true
command = "node"
args = ["constraint-hub/mcp/project-server.mjs"]
```

本格式已由本机 `codex-cli 0.172.0` 验证。不要使用 `--ignore-user-config`，否则可能绕过已有网关登录。

## Claude Code

仓库已内置项目根目录 `.mcp.json`：

```json
{
  "mcpServers": {
    "embedkit_constraints": {
      "type": "stdio",
      "command": "node",
      "args": ["constraint-hub/mcp/project-server.mjs"]
    }
  }
}
```

如果客户端版本使用命令行管理 MCP，应把同一 `node` 命令和参数注册为本地 stdio 服务，并保持项目级作用域。

## Gemini CLI

仓库已内置项目级 `.gemini/settings.json`：

```json
{
  "mcpServers": {
    "embedkit_constraints": {
      "command": "node",
      "args": ["constraint-hub/mcp/project-server.mjs"],
      "timeout": 30000,
      "trust": false
    }
  }
}
```

## 内部调用顺序（AI 工具或接入开发者参考）

首次接入：

1. 调用 `constraints_package_status`，确认包版本、规则数和边界元数据。
2. 调用 `constraints_begin_task`，传入实际任务、专业、平台和预算档位。
3. 先使用首屏压缩规则卡；只有需要原文条款时才调用 `constraints_get_rule_details`。
4. 仅在 `nextCursor` 非空时调用 `constraints_get_task_page`。
5. 任务结束后调用 `constraints_close_task` 释放内存会话。

节省 Token 时使用 `economy` 预算，不重复请求已返回的规则详情，并让 AI 在开始修改前列出 `matchedRuleIds`、`requiredGate` 和未知项。约束响应是开发输入，不等于已经满足门禁；调用方仍需按项目 `AGENTS.md` 完成方案、审核、测试和 Git 检查点。

## 停用与卸载

停止当前 AI 会话即可；服务随客户端关闭，没有常驻进程、数据库或写入状态，stdin 关闭后会清理本次候选预览临时目录。若要在某个客户端停用，禁用项目中的 `embedkit_constraints` 即可，不需要卸载 Constraint Hub。

## 切换到正式签名发布包

只有在完整规则迁移、审核、验证、独立批准、签名和回退包登记完成后，才把启动参数切换为：

```text
node D:/python/EmbedKit/constraint-hub/mcp/stdio-server.mjs --formal-release-root <正式发布目录> --trusted-keys <外部可信公钥配置>
```

可信公钥配置必须位于正式发布目录之外。加载器会联合核对运行包、候选验证证据、独立批准、Ed25519 发布证明和实际回退运行包；全部通过后才返回 `formalRelease=true`。普通 `--runtime-bundle` 即使包含 `published` 规则也始终返回 `formalRelease=false`，客户端不得根据路径名称或规则状态推断正式发布。
