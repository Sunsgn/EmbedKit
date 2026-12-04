# EmbedKit Constraint Hub

Constraint Hub 是 EmbedKit 的嵌入式 AI 约束知识内部实现。当前阶段包含独立知识契约、确定性编译器、可信运行包加载器、只读任务运行时、网页只读目录和 stdio MCP 候选预览；尚未接入 Local Agent 统一服务或工程模型。

工程自动接入正在按 `project_files/docs/CONSTRAINT_HUB_PROJECT_INTEGRATION_PLAN.md` 分阶段实现。阶段 0 引导已提供 `constraint-hub/integration/execution-plan.json` 和 `scripts/constraint-integration-orchestrator.mjs`，用于校验固定任务图、在隔离 worktree 中执行有界命令、检测主工作树重叠、记录哈希链事件并从中断状态恢复。运行状态只写入已忽略的 `.work/constraint-integration/<runId>/`。

```text
node scripts/constraint-integration-orchestrator.mjs plan
node scripts/constraint-integration-orchestrator.mjs run --run-id <runId>
node scripts/constraint-integration-orchestrator.mjs status --run-id <runId>
node scripts/constraint-integration-orchestrator.mjs resume --run-id <runId>
node scripts/constraint-integration-orchestrator.mjs verify --final --run-id <runId>
```

当前引导增量不写用户工程、不生成 AI 客户端配置，也不表示创建/导入项目接入已经完成。外部客户端、正式发布物和跨平台兼容探针仍受任务图中的人类门禁约束。

## 边界

- `source/` 是未来唯一可编辑知识源；当前尚未迁移正式约束包。
- `generated/` 只能由编译器生成，不提交 Git，也不得手工编辑。
- 编译器把所有 Markdown、JSON 和引用内容视为数据，不执行包内脚本。
- 正式包迁移必须先完成现有包基线取证、逐文件比较、原有软件/硬件验证和用户批准。
- 本目录不修改嵌入式工具箱、公共路由、Agent 合同、项目 Schema 或其他模块的依赖锁文件。

## 使用

运行独立测试：

```powershell
npm --prefix constraint-hub ci
npm --prefix constraint-hub test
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

从已固定的 98 文件权威基线生成代表性候选包（只读权威目录，输出目录须为空）：

```powershell
node constraint-hub/migration/build-representative.mjs --root <权威约束目录> --output <候选输出目录>
```

校验尚未进入运行包的硬件、PCB、BOM稳定ID提案：

```powershell
node constraint-hub/migration/verify-id-proposals.mjs --root <权威约束目录>
```

审计完整迁移覆盖率（只读，不生成候选或发布包）：

```powershell
node constraint-hub/migration/audit-full-migration.mjs --root <权威约束目录>
```

完整迁移的分阶段门禁与多角度审核见 [`migration/FULL_MIGRATION_PLAN.md`](migration/FULL_MIGRATION_PLAN.md)。审计器以活动稳定规则ID为迁移边界，不会把模板、示例、工具脚本或尚未审核的硬件提案自动转成运行规则。

以只读候选预览模式启动 stdio MCP 服务：

```powershell
node constraint-hub/mcp/stdio-server.mjs --authoritative-root <权威约束目录>
```

该模式每次启动都会核对 98 文件、86 份 Markdown 和聚合 SHA-256，在临时目录构建十条代表性候选规则，并在退出时清理临时目录。所有工具响应都带有 `constraintHubBoundary.mode=representative-preview`、`readOnly=true` 和 `formalRelease=false`，不能视为正式约束发布或执行批准。Codex、Claude Code 和 Gemini CLI 的配置示例及推荐调用顺序见 [`compatibility/MCP_CLIENT_SETUP.md`](compatibility/MCP_CLIENT_SETUP.md)。

使用全部25条已审核稳定ID的完整候选预览：

```powershell
node constraint-hub/mcp/stdio-server.mjs --full-candidate-root <权威约束目录>
```

完整候选仍为只读、未签名、未正式发布，但比十条代表性切片覆盖完整。AI客户端日常接入优先使用完整候选；代表性模式保留用于迁移回归和最小路由诊断。

对已构建的完整候选执行权威软件检查、Python单测和硬件回归，并生成哈希绑定的验证证据：

```powershell
node constraint-hub/release/validate-candidate.mjs --authority-root <权威约束目录> --candidate-root <完整候选目录>
```

该命令只执行权威包中固定路径的已知验证工具，使用参数化子进程且禁止Python字节码缓存。验证证据写入候选目录，不修改权威包；即使全部通过，结果仍为 `candidate-validated` 和 `formalRelease=false`。

正式发布门禁支持外部 Ed25519 信任根、显式批准、验证证据和实际回退运行包的联合核验。详细目录契约和命令见 [`release/README.md`](release/README.md)。私钥不进入 Constraint Hub；缺少或不匹配任一发布材料时均失败关闭。

已完成审核并生成正式运行包后，可改用：

```powershell
node constraint-hub/mcp/stdio-server.mjs --runtime-bundle <已验证运行包目录>
```

候选目录包含 `source/`、经校验的 `runtime/` 和 `migration-report.json`。规则的本地来源必须同时声明 `sourceReferences` 与 `sourceLocations`；编译器核对来源文件、锚点、标题、文件 SHA-256 和条款 SHA-256，运行加载器再核对规则卡的来源摘要。构建器用不落盘的发布态副本执行代表性路由预审，持久化规则保持 `candidate`，不会被正式运行时激活。候选生成不修改或发布权威约束包。

## 当前完成范围

- 规则、经验、任务方案、批准、客户端身份和 AI 数据边界 Schema；
- 规则 ID、信任等级、依赖、冲突和压缩规则卡校验；
- 完整 UTF-8 响应预算校验；
- 规范化 JSON、文件哈希、包聚合哈希和确定性生成物；
- 同一输入重复构建哈希一致性测试；
- 目录文件数、Markdown 数、逐文件 SHA-256 和聚合哈希的只读盘点；
- 只读任务路由、内存会话、响应预算、规则详情去重和会话关闭；
- 五项只读 MCP 工具的内部合同、分页读取、受控错误映射和兼容模式传输度量；
- 五项工具的只读 stdio MCP 传输、初始化门禁、消息上限、候选边界元数据和端到端回归；
- 软件、硬件、PCB、BOM和验证的统一任务路由扩展；
- 硬件产物、危险评估、工程量和发现的数据合同。
- 可执行 JSON Schema 请求与响应校验；
- 版本化证据路由注册表、中英文边界匹配和匹配证据；
- 知识源、兼容包和运行包三类哈希，以及逐文件校验的只读运行包加载器；
- 阻断规则完整首发、非阻断规则稳定分页和一次性会话游标。
- 全局、任务匹配和仅依赖三类规则激活范围；L0只包含真正全局阻断规则。
- 可信候选包的内存激活、已有服务固定包版本、上一有效包回退。
- 带工程量、条件、来源和硬件版本的风险证据模型。
- 当前权威约束包的98文件/86 Markdown只读迁移基线和代表性切片门禁。
- 十条稳定锚点规则的可复现候选构建，覆盖方案、授权、证据、软件资源、功耗验证、状态恢复、风险/加载和数据新鲜度；电子硬件、PCB、BOM在稳定规则ID审核前保持只读参考。
- 硬件、PCB、BOM候选ID的提案注册、三视角审核和基线/章节哈希校验；提案不会进入运行包。

尚未实现的能力不会被声明为完成，包括正式约束完整迁移、签名发布运行包、Local Agent 统一注册、网页写入管理、提案写入、实际修改/执行门禁和 Git/CI 门禁。当前 stdio MCP 只提供代表性候选预览或加载已验证运行包；`requiredGate` 只声明调用方必须满足的门禁，不代表只读 Constraint Hub 已执行批准或硬件操作。
