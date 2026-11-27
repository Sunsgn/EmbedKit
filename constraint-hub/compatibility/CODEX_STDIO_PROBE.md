# Codex stdio MCP 兼容探针报告

日期：2026-11-27

客户端：`codex-cli 0.172.0`

结论：通过

## 范围

本次只验证一次性 stdio MCP 探针，不读取正式约束包、不读取用户工程、不修改全局 MCP 配置，也不接入 EmbedKit 公共代码。

临时探针提供：

- `probe_status`：返回确定性状态和中文结构化内容；
- `probe_page`：返回两页结果和 `nextCursor`；
- `probe_error`：返回受控工具错误且不终止服务。

探针在验证后已删除。

## 基础兼容性

1. Codex CLI 声明支持 stdio 命令型 MCP 和 Streamable HTTP URL 型 MCP。
2. 一次性配置覆盖可被 Codex 正确解析：

   ```text
   enabled: true
   transport: stdio
   command: node
   args: D:/python/EmbedKit/constraint-hub/.tmp/mcp-probe.mjs
   ```

3. 未向用户级 `config.toml` 写入 MCP 配置。
4. 探针协议自测通过：
   - `initialize`；
   - `notifications/initialized`；
   - `tools/list`；
   - `tools/call`；
   - `structuredContent`；
   - UTF-8 中文内容。
5. 临时 Codex 会话使用 `--ephemeral`，未写入会话历史。

## 真实端到端结果

首次使用 `--ignore-user-config` 时，子 Codex 绕过了本机已有网关配置，先发生模型请求超时，沙箱外重试后返回：

```text
401 Unauthorized: Missing bearer or basic authentication in header
```

这不是 stdio MCP 协议故障，而是测试方式错误。随后保留本机网关配置重新运行，模型连接和 MCP 工具发现成功。只读非交互会话的默认审批策略会拒绝 MCP 工具调用，因此最终使用客户端提供的 `--approve-for-me` 进行受控测试。

最终结果：

- `probe_status`：调用成功；
- UTF-8 中文 `嵌入式约束`：保持正确；
- `probe_page` 第一页：返回 `nextCursor=p2`；
- `probe_page` 第二页：使用 `p2` 成功获取，`nextCursor=null`；
- `probe_error`：Codex识别为受控工具失败；
- 错误后服务保持运行，模型正常生成最终结果。

模型最终输出：

```json
{
  "status_ok": true,
  "unicode_ok": true,
  "pages": [1, 2],
  "controlled_error_ok": true
}
```

本机使用网关方式连接Codex，不需要执行官方账号登录。正式桥接器和后续测试必须保留现有网关配置，不能使用 `--ignore-user-config`。

## 官方资料状态

尝试读取官方 OpenAI Codex MCP 页面时返回 HTTP 403，因此本报告不把无法获取的网页内容作为验证证据。当前结论基于本机 Codex CLI 帮助、一次性配置解析、本地协议自测和真实网关会话工具调用。

## 正式实现约束

1. 正式 stdio 桥接器必须复用现有 Local Agent 状态，不能启动第二套知识服务；
2. 普通交互使用用户明确批准，自动化测试才允许使用受控自动审批；
3. 不得依赖 `--ignore-user-config`，避免绕过本机网关；
4. 不得把自动审批配置写入正式全局配置；
5. 保持分页、UTF-8、受控错误和服务存活回归测试；
6. 临时探针和输出必须在验证后清理。
