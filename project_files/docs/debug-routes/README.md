# AI 调试路由

EmbedKit 只生成调试任务、约束外部执行边界并导入结果，不安装、启动或代理 McuBuddy、pyOCD、J-Link、Keil、IAR、串口工具或仪器。纯浏览器版本可以独立使用本模块；真实操作由用户选择的本机 AI 客户端或人工完成。

## 实际工作流

1. 在“嵌入式工具箱 → AI 调试路由”选择真实症状。
2. 填写预期、实际、复现条件和可选工程/设备/固件标识。
3. 引用本机日志、ELF、MAP、固件或波形。路径仅写入任务文本，不被网页读取或上传。
4. 导出任务 JSON 和 AI 指令 Markdown。
5. 交给具备本机工具权限的 AI；不能执行时必须返回 `blocked` 或 `not_executed`。
6. 导入 `debug-result.json`，查看已验证事实、推断、未知项、操作和清理状态。
7. 显式导出任务/结果完成换机迁移；本机路径、探针和工具状态必须重新绑定。

任务最大 256 KiB、引用最多 16 项；结果最大 2 MiB、各结果集合最多 200 项；本机历史最多 50 条、2 MiB。历史可能含绝对路径，默认不进入工作区备份。

契约位于：

- `project_files/schemas/debug-task.schema.json`
- `project_files/schemas/debug-result.schema.json`
- 前端确定性校验：`frontend/src/tools/debug-routing/debugRouting.ts`

安全和证据规则见 [DEBUG_ROUTING_POLICY.md](./DEBUG_ROUTING_POLICY.md)，换机恢复见 [ENVIRONMENT_RESTORE.md](./ENVIRONMENT_RESTORE.md)。
