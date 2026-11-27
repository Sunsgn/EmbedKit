# Codex stdio MCP 兼容探针报告

日期：2026-11-27

客户端：`codex-cli 0.172.0`

结论：部分通过，端到端工具调用受本机 Codex CLI 认证阻断

## 范围

本次只验证一次性 stdio MCP 探针，不读取正式约束包、不读取用户工程、不修改全局 MCP 配置，也不接入 EmbedKit 公共代码。

临时探针提供：

- `probe_status`：返回确定性状态和中文结构化内容；
- `probe_page`：返回两页结果和 `nextCursor`；
- `probe_error`：返回受控工具错误且不终止服务。

探针在验证后已删除。

## 已通过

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
5. 临时 Codex 会话使用 `--ephemeral` 和只读沙箱启动。

## 未通过或未完成

真实 Codex 子会话在模型请求阶段连续超时：

```text
Reconnecting... 2/5
Reconnecting... 3/5
Reconnecting... 4/5
Reconnecting... 5/5
Falling back from WebSockets to HTTPS transport. request timed out
```

由于模型服务连接没有建立，本次不能证明：

- 模型成功发现并主动调用探针工具；
- 两页结果在真实工具调用中正确衔接；
- 模型正确识别受控工具错误；
- 工具调用后的会话仍然可继续。

该失败发生在模型传输阶段，没有观察到 MCP 协议错误，但不能据此把端到端结果判定为通过。

随后在沙箱外网络条件下重试，模型端点可以返回明确响应，但本机 Codex CLI 没有登录，最终结果为：

```text
401 Unauthorized: Missing bearer or basic authentication in header
codex login status: Not logged in
```

因此可以确认第二次失败由本机 Codex CLI 缺少认证导致，而不是探针返回了 MCP 协议错误。本次任务没有执行登录、写入认证信息或修改用户级 Codex 配置。

## 官方资料状态

尝试读取官方 OpenAI Codex MCP 页面时返回 HTTP 403，因此本报告不把无法获取的网页内容作为验证证据。当前结论只基于本机 Codex CLI 帮助、一次性配置解析结果和本地协议自测。

## 后续门禁

在本机 Codex CLI 完成用户授权的正常登录后，正式实现 stdio 桥接器前必须重新执行真实端到端探针，并满足：

1. `probe_status` 调用成功；
2. UTF-8 中文内容保持正确；
3. 分页完整获取两页；
4. 受控错误不会使服务退出；
5. 未修改用户级 MCP 配置；
6. 临时探针和输出已清理。

在以上条件全部通过前，Codex stdio 兼容状态保持为 `conditional`。
