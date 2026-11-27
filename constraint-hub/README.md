# EmbedKit Constraint Hub

Constraint Hub 是 EmbedKit 的嵌入式 AI 约束知识内部实现。当前阶段只包含独立的知识契约、确定性编译器、只读基线盘点和测试，不接入前端、Local Agent、MCP 或工程模型。

## 边界

- `source/` 是未来唯一可编辑知识源；当前尚未迁移正式约束包。
- `generated/` 只能由编译器生成，不提交 Git，也不得手工编辑。
- 编译器把所有 Markdown、JSON 和引用内容视为数据，不执行包内脚本。
- 正式包迁移必须先完成现有包基线取证、逐文件比较、原有软件/硬件验证和用户批准。
- 本目录不修改嵌入式工具箱、公共路由、Agent 合同、项目 Schema 或依赖锁文件。

## 使用

运行独立测试：

```powershell
node --test constraint-hub/tests/*.test.mjs
```

只读盘点一个目录：

```powershell
node constraint-hub/compiler/inventory.mjs --root <目录>
```

检查知识源但不写生成物：

```powershell
node constraint-hub/compiler/compile.mjs --source <source目录> --manifest <manifest.json> --check
```

生成索引时必须指定一个不存在或为空的输出目录：

```powershell
node constraint-hub/compiler/compile.mjs --source <source目录> --manifest <manifest.json> --output <输出目录>
```

## 当前完成范围

- 规则、经验、任务方案、批准、客户端身份和 AI 数据边界 Schema；
- 规则 ID、信任等级、依赖、冲突和压缩规则卡校验；
- 完整 UTF-8 响应预算校验；
- 规范化 JSON、文件哈希、包聚合哈希和确定性生成物；
- 同一输入重复构建哈希一致性测试；
- 目录文件数、Markdown 数、逐文件 SHA-256 和聚合哈希的只读盘点；
- 只读任务路由、内存会话、响应预算、规则详情去重和会话关闭；
- 四项 MCP 工具的内部合同与受控错误映射；
- 软件、硬件、PCB、BOM和验证的统一任务路由扩展；
- 硬件产物、危险评估、工程量和发现的数据合同。

尚未实现的能力不会被声明为完成，包括正式约束迁移、MCP 传输与 Local Agent 注册、网页管理、提案写入、签名发布和 Git/CI 门禁。
