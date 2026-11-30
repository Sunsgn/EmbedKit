# Constraint Hub 工程自动接入设计方案

## 文档状态

- 版本：V1.2
- 状态：方案已生成，待多角度审核；未授权进入实现
- 适用范围：EmbedKit 工程中心、Local Agent、Constraint Hub、Codex、Claude Code、Gemini CLI
- 不包含：工程源码生成、固件修改、编译烧录、EDA 操作、Git 自动提交、正式约束包发布

## 1. 背景与目标

当前 Constraint Hub 已能通过项目级 MCP 配置供 AI 工具调用，但使用者必须从 EmbedKit 仓库根目录启动客户端。真实嵌入式开发通常发生在独立工程目录中，手工复制配置、填写路径和维护多份约束包不方便，也容易产生过期副本。

本方案的目标是：使用者在 EmbedKit 中新建本地工程或选择已有工程后，只需查看一次变更预览并确认，系统即可为该工程接入中央 Constraint Hub。后续在工程目录中直接打开受支持的 AI 工具即可使用约束，不需要复制完整约束包或理解 MCP 配置细节。

完成后的真实工作流必须是：

```text
新建本地工程或选择已有工程
→ Local Agent 授权并识别目录
→ 检查现有 AI 配置
→ 显示确定性变更计划
→ 用户确认
→ 安全合并项目级配置
→ 验证 Constraint Hub 服务
→ 用户在工程中直接使用 AI
```

## 2. 设计原则

1. 约束包保持单一中央运行源，不向每个项目复制完整知识包。
2. 项目接入配置与 Constraint Hub 运行实现分离，升级约束包不应反复改写项目。
3. 所有项目写入必须先计划、再确认、后应用，不允许静默修改。
4. Local Agent 只在用户授权的工程根目录内操作固定白名单文件。
5. 已有 `AGENTS.md`、MCP 配置、源码、固件、测试和 EDA 文件不得被覆盖或删除。
6. 无法识别、存在冲突或验证失败时必须停止并保留原文件。
7. AI 客户端首次安全确认不能绕过，也不能被描述为项目修改授权。
8. 约束响应按任务加载，不能把完整约束正文写入项目提示词造成 Token 浪费。
9. 当前候选运行包必须继续显示 `formalRelease=false`，不得冒充正式发布。
10. 浏览器版在 Local Agent 离线时仍可查看工程档案和历史接入状态。

## 3. 当前基础与缺口

现有系统已经具备：

- 工程中心的本地目录选择、扫描和工程档案保存；
- Local Agent 的 `local-picker`、`project-scan` 和有界目录授权；
- 本机工程路径与便携工程档案分离的本地绑定；
- Constraint Hub 的确定性编译、候选运行时、五项只读 MCP 工具和 Token 预算；
- Codex、Claude Code、Gemini CLI 的 EmbedKit 仓库级项目配置样例。

仍缺少：

- Constraint Hub 在 Local Agent 中的统一运行和能力注册；
- 独立工程的 MCP 传输兼容方案；
- 可持续的工程目录绑定；
- 配置变更计划、格式保留合并、备份、事务应用和回退；
- 工程中心的接入状态、冲突处理和验证界面；
- 新建真实本地工程目录的受控能力；
- 三种客户端在独立工程目录中的端到端验证。

## 4. 总体架构

```text
权威约束源
    │ 编译、审核、验证
    ▼
Local Agent 中央 Constraint Hub 运行包
    │ 只读 MCP
    ├──────────────┬──────────────┐
    ▼              ▼              ▼
 Codex        Claude Code     Gemini CLI
    ▲              ▲              ▲
    └────── 工程级自动发现配置 ──────┘
                         ▲
                         │ 计划、确认、受控写入
                    EmbedKit 工程中心
```

Local Agent 只运行一套 Constraint Hub 服务，不为每个工程启动独立知识服务。项目配置只声明如何连接本机服务。

## 5. 关键架构决策

### 5.1 MCP 传输必须先实机验证

首选使用 Local Agent 提供的 Streamable HTTP MCP：

```text
http://127.0.0.1:<stable-agent-port>/mcp/constraints
```

实施前必须分别验证当前支持版本的 Codex、Claude Code、Gemini CLI 是否能够：

1. 从项目配置自动发现 HTTP MCP；
2. 完成首次信任确认；
3. 调用 `constraints_package_status`；
4. 返回预期规则数和 `formalRelease=false`；
5. 在客户端关闭后释放会话。

如果某个客户端不支持 HTTP MCP，才为该客户端启用 stdio 适配器。不能在完成探针前默认向所有工程写入 `.embedkit/constraint-mcp.mjs`。

### 5.2 Local Agent 使用稳定端点

- MCP 复用 Local Agent 已有进程，不启动第二个后台服务；
- 只监听 `127.0.0.1` 和 `::1`；
- 正式项目配置使用稳定端口，不允许运行时随机换端口后静默失效；
- 端口被占用时 Local Agent 启动失败并给出明确诊断，不冒充其他服务；
- 客户端连接后必须核对服务名、协议版本和 Constraint Hub 能力。

### 5.3 运行包与编辑源分离

Constraint Hub 的权威源负责修改、审核和生成候选包；Local Agent 只加载经过验证的运行包。推荐数据目录：

```text
Windows: %LOCALAPPDATA%\EmbedKit\constraint-hub\
Linux:   ~/.local/share/embedkit/constraint-hub/
macOS:   ~/Library/Application Support/EmbedKit/constraint-hub/
```

布局：

```text
constraint-hub/
├─ active.json
├─ bundles/
├─ rollback/
└─ audit/
```

新运行包必须先安装到独立目录，验证通过后原子切换 `active.json`。失败时继续使用旧包。普通工程不能直接修改中央运行包。

### 5.4 本机状态与便携状态分离

Local Agent 负责保存真实路径、目录授权、备份、操作日志和运行包状态。浏览器只缓存显示状态。项目目录最多保存无敏感信息的接入声明，不保存绝对路径、令牌、备份路径或本机客户端位置。

首期可以不创建 `.embedkit/constraint-binding.json`；接入状态由 Local Agent 注册表和实际配置文件共同重建。确需跨计算机表达“本项目希望使用 Constraint Hub”时，再增加稳定、无时间戳的 `.embedkit/constraints.json`，避免每次验证造成 Git 噪声。

## 6. 用户流程

### 6.1 选择已有工程

1. 用户在工程中心点击“选择已有工程”；
2. Local Agent 弹出系统目录选择器；
3. 用户选择目录后，系统执行有界扫描；
4. Local Agent 创建持久工程绑定；
5. 工程中心保存档案并显示识别结果；
6. 页面提示“是否接入 AI 开发约束”；
7. 用户打开变更预览；
8. 系统显示新增、不变、合并、冲突和不支持项；
9. 用户确认后才写入；
10. Local Agent 执行服务自检，页面显示接入状态；
11. 用户在工程目录打开 AI 客户端并完成首次信任确认。

### 6.2 新建本地工程

1. 用户点击“新建本地工程”；
2. 选择父目录；
3. 输入工程名称；
4. Local Agent 生成创建计划并显示完整目标路径；
5. 用户确认后创建空目录；
6. 系统创建工程档案和持久目录绑定；
7. 自动进入约束接入预览。

首期只创建空目录，不默认生成芯片、RTOS、IDE、构建系统、固件或测试模板。后续工程模板能力必须通过独立适配器扩展。

### 6.3 空白工程档案

保留现有“空白档案”入口。它不创建本地目录、不要求 Local Agent、不自动接入约束。

## 7. 项目级文件范围

允许管理的文件白名单：

```text
AGENTS.md
.codex/config.toml
.mcp.json
.gemini/settings.json
.embedkit/constraints.json（后续可选）
```

禁止通过本功能修改：

- 工程源码、固件、测试工程和构建产物；
- Keil、IAR、CMake、Make、Ninja 等工程配置；
- PCB、原理图、BOM 和 EDA 文件；
- Git 配置、Git 索引、提交记录和 CI 工作流；
- 其他脚本、工具链或用户配置。

## 8. 持久工程绑定

新增 Local Agent 本地模型：

```ts
interface AgentProjectBinding {
  schemaVersion: 1;
  bindingId: string;
  projectId: string;
  canonicalRoot: string;
  rootIdentity: string;
  permissions: Array<'scan' | 'constraint-config'>;
  createdAt: string;
  verifiedAt: string;
  revokedAt?: string;
}
```

要求：

- 浏览器请求只提交 `bindingId`，不能提交任意绝对路径；
- 每次写入前重新解析 `realpath` 并核对 `rootIdentity`；
- Windows 必须检查 Junction 和重解析点，其他平台检查符号链接；
- 目标文件解析后的路径必须仍位于授权根目录内；
- 工程移动、替换或身份变化后绑定失效；
- 用户删除工程记录时可以选择是否撤销绑定；
- 旧版仅含路径的绑定只能迁移为“需要重新授权”，不能自动提升为写权限。

## 9. Agent API 设计

建议增加能力：

```text
constraint-hub
project-binding
project-create
project-constraint-plan
project-constraint-apply
project-constraint-verify
project-constraint-rollback
```

建议接口：

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/constraints/status` | 查询运行包、边界和能力 |
| POST | `/api/project-bindings` | 将已选择目录注册为持久绑定 |
| DELETE | `/api/project-bindings/:id` | 撤销绑定 |
| POST | `/api/projects/create/plan` | 生成空目录创建计划 |
| POST | `/api/projects/create/apply` | 创建已确认的目录 |
| POST | `/api/projects/constraints/plan` | 生成配置变更计划 |
| POST | `/api/projects/constraints/apply` | 应用指定计划 |
| POST | `/api/projects/constraints/verify` | 验证配置和 MCP 服务 |
| POST | `/api/projects/constraints/rollback` | 回退指定操作 |

新增能力应采用能力协商和接口 `schemaVersion`。除非存在不兼容的全局协议变化，不因增加可选路由直接破坏现有 Agent 协议和无关功能。

## 10. 变更计划模型

```ts
type FileOperation =
  | 'create'
  | 'managed-merge'
  | 'unchanged'
  | 'conflict'
  | 'unsupported';

interface IntegrationPlan {
  schemaVersion: 1;
  planId: string;
  bindingId: string;
  rootIdentity: string;
  packageVersion: string;
  formalRelease: boolean;
  sourceSnapshot: Array<{
    path: string;
    sha256: string | null;
  }>;
  actions: Array<{
    path: string;
    operation: FileOperation;
    summary: string;
    preview?: string;
    conflictReason?: string;
  }>;
  expiresAt: string;
}
```

规则：

- 计划有效期默认 10 分钟；
- 计划只覆盖白名单文件；
- 应用前重新计算所有源文件哈希；
- 任一源文件变化则整个计划失效；
- 存在 `conflict` 或 `unsupported` 时默认禁止整体应用；
- 同一个 `planId` 重复提交必须幂等；
- 每个 `bindingId` 同时只允许一个写任务。

## 11. 配置合并策略

### 11.1 AGENTS.md

只管理带版本的标记块：

```markdown
<!-- EMBEDKIT-CONSTRAINTS:BEGIN schema=1 -->
本项目使用 EmbedKit Constraint Hub。开始任务前按任务获取适用约束、门禁和未知项；约束响应不代表测试或发布已经通过。
<!-- EMBEDKIT-CONSTRAINTS:END -->
```

- 文件不存在：创建；
- 文件存在且无管理块：在预览后追加；
- 管理块一致：不修改；
- 管理块被修改、重复或不完整：报告冲突；
- 用户其他内容不得重排；
- 必须检查大小写冲突，例如 Windows 上的 `agents.md`；
- 需要报告可能生效的父目录 `AGENTS.md`，但不得修改授权根目录之外的文件。

### 11.2 JSON/JSONC

- 使用支持 AST 编辑和格式保留的解析器；
- 只管理 `mcpServers.embedkit_constraints`；
- 其他键、其他 MCP 服务、缩进和换行尽量保持；
- 同名配置一致时不修改；
- 同名配置不同或文件无法解析时停止；
- 不允许为了合并一个键而重写未知配置。

### 11.3 TOML

- 使用正式 TOML 解析器验证现有文件；
- 只管理 `mcp_servers.embedkit_constraints`；
- 不修改模型、网关、登录、权限、沙箱和其他 MCP 服务；
- 新表可以通过受管理块追加到文件末尾，避免重排全部 TOML；
- 同名表内容不同、语法错误或存在重复键时停止。

## 12. 事务写入、备份与回退

应用过程：

1. 校验绑定、计划、有效期和根目录身份；
2. 获取工程级互斥锁；
3. 重新校验源文件哈希；
4. 创建操作日志和备份；
5. 在同一文件系统写入临时文件；
6. 重新解析临时 JSON、TOML 和管理块；
7. 原子替换目标文件；
8. 校验最终哈希；
9. 执行 Constraint Hub 服务自检；
10. 写入完成记录并释放锁。

任一步失败必须自动恢复本操作已经替换的文件。不能把“写入一部分文件”记录为成功。

回退规则：

- 新建文件只有在当前哈希仍与系统写入版本相同时才可删除；
- 合并文件只回退系统管理的键或管理块；
- 用户后续修改过的文件停止自动回退并显示差异；
- 不执行 `git reset`、`git checkout`、清理工作区或自动提交；
- 备份存放在 Local Agent 数据目录，不默认污染工程；
- 建议每工程最多保留 20 次、30 天，并设置总容量上限；
- 清理备份前保留最新一次成功接入和最新一次回退证据。

## 13. 安全边界

- Local Agent 只绑定回环地址；
- 浏览器写接口必须校验允许的 `Origin`、`Host`、请求类型和大小；
- 写操作需要持久目录绑定、短期计划 ID 和一次性确认令牌；
- MCP 端点与工程写入端点必须分离；
- MCP 工具保持只读，不能通过 AI 调用修改工程接入配置；
- MCP 不读取项目源码、固件、日志或本机目录；
- 日志不得记录完整配置、令牌、源码或敏感路径；
- 不接受客户端传入的 Shell 字符串；
- 所有文件操作使用参数化 API 和真实路径包含性校验；
- 计划预览长度、文件大小、请求体、并发任务和日志数量必须有上限。

## 14. 工程中心界面

### 14.1 工程入口

保留并明确区分：

- 新建本地工程；
- 选择已有工程；
- 创建空白档案；
- 导入工程档案。

### 14.2 AI 约束接入卡

显示：

- Constraint Hub 服务状态；
- 运行包版本和 `formalRelease`；
- 工程配置状态；
- 已选择的 AI 客户端；
- 配置漂移和冲突；
- 最近一次服务自检；
- 客户端是否完成真实调用验证。

状态限定为：

```text
未接入
待确认
已配置
配置漂移
存在冲突
Local Agent 离线
运行包不可用
客户端待授权
客户端已实测
```

操作：

- 检查接入；
- 查看变更；
- 确认集成；
- 验证服务；
- 修复配置；
- 撤销接入。

“已配置”只能说明配置文件和服务自检通过，不能说明 AI 一定调用或遵守了约束。“客户端已实测”必须来自真实客户端调用证据。

### 14.3 客户端选择

- PATH 检测只作为推荐，不作为事实；
- 状态区分“已检测”“未检测”“无法确认”“已配置未实测”“真实调用通过”；
- 默认勾选已检测客户端；
- 用户可手工选择；
- 不要求同时配置三种客户端；
- 页面不得自动启动 Codex、Claude Code 或 Gemini，也不得自动消耗 AI Token。

## 15. 新建目录规则

工程名称必须：

- 禁止路径分隔符和路径穿越；
- 处理 Windows 保留名；
- 禁止尾随空格和句点；
- 设置字符和路径长度上限；
- 执行 Unicode 规范化；
- 目标目录存在且非空时停止；
- 目标目录已存在但为空时也必须明确提示；
- 创建计划只允许在用户选择的父目录下一层创建，不接受任意嵌套路径。

## 16. Token 与上下文策略

项目 `AGENTS.md` 只保存简短调用流程，不保存完整规则正文。AI 推荐流程：

1. 调用 `constraints_package_status`；
2. 使用实际任务调用 `constraints_begin_task`；
3. 优先使用 `economy` 预算和首屏规则卡；
4. 只有需要原文时调用 `constraints_get_rule_details`；
5. 只有存在 `nextCursor` 时请求下一页；
6. 修改前列出 `matchedRuleIds`、`requiredGate` 和未知项；
7. 任务结束后调用 `constraints_close_task`。

服务器还必须保留会话 TTL、活动会话上限、响应字节上限和相同规则详情去重。软件任务不得默认加载无关 PCB/BOM 规则，硬件协同任务才激活对应专业和验证规则。

## 17. 失败与降级

| 场景 | 行为 |
|---|---|
| Local Agent 离线 | 工程档案和历史状态可查看，禁止本地写入 |
| Constraint Hub 运行包不可用 | 不生成可应用计划，显示诊断 |
| MCP 端口被占用 | Local Agent 明确启动失败，不切换到未知随机端口 |
| 客户端未安装或未登录 | 允许生成配置，但标记未实测 |
| 客户端未批准 MCP | 保持配置，显示待授权 |
| JSON/TOML 无法解析 | 停止并报告文件与错误位置 |
| 同名 MCP 配置不同 | 报告冲突，不改名规避 |
| AGENTS 管理块被修改 | 报告漂移，禁止自动覆盖 |
| 计划后源文件变化 | 计划失效，重新生成 |
| 写入中断 | 根据操作日志自动恢复 |
| 工程被移动或替换 | 绑定失效，要求重新定位 |
| 用户修改了待回退文件 | 停止自动回退并显示差异 |
| 约束运行包升级 | 项目配置协议兼容时不改写项目 |
| 正式发布证据不足 | 保持 `formalRelease=false` |

## 18. 测试矩阵

### 18.1 单元测试

- 工程名称和跨平台路径校验；
- 根目录包含性、符号链接和 Junction；
- JSON/JSONC AST 合并和格式保留；
- TOML 解析、追加、重复键和冲突；
- AGENTS 管理块创建、更新、漂移和重复；
- 计划过期、哈希漂移、幂等和并发锁；
- 白名单文件和大小上限；
- 备份保留与安全回退；
- 旧本地绑定迁移；
- Constraint Hub Token 预算和会话释放。

### 18.2 Local Agent 集成测试

- 目录选择、持久绑定和撤销；
- 新建空目录；
- 已有工程扫描后生成计划；
- 事务写入中途失败恢复；
- 进程重启后的操作日志恢复；
- 工程移动、删除和身份变化；
- Windows、Linux、macOS 权限与路径；
- Local Agent 离线和运行包损坏；
- 约束运行包原子升级和回退；
- 多页面并发提交同一工程。

### 18.3 客户端验收

- Codex 项目配置自动发现和真实 MCP 调用；
- Claude Code 项目配置自动发现、首次批准和真实调用；
- Gemini CLI 项目配置自动发现、首次批准和真实调用；
- 客户端未安装、未登录、旧版本和配置不支持时的真实状态；
- 三种客户端并存且不覆盖其他 MCP 服务；
- 工程不位于 EmbedKit 仓库时仍可调用；
- Local Agent 关闭后客户端得到可定位错误；
- 服务恢复后无需重新写项目配置。

### 18.4 端到端流程

```text
选择已有工程
→ 扫描并保存工程档案
→ 生成约束接入计划
→ 确认应用
→ Codex 真实调用
→ 返回任务规则
→ 模拟配置漂移
→ 检测冲突
→ 回退并恢复原文件
```

```text
新建本地空目录
→ 创建持久绑定
→ 接入 Claude Code
→ 首次安全确认
→ 查询约束状态
→ Local Agent 重启
→ 无需重写配置继续调用
```

## 19. 分阶段实施

### 阶段 0：传输与发布探针

- 验证三种客户端的 HTTP MCP 配置；
- 验证稳定端口、首次信任和离线恢复；
- 固定首选传输和必要的 fallback；
- 输出探针证据，不写生产工程接入代码。

### 阶段 1：Local Agent 只读 Constraint Hub

- 注册能力和版本化状态接口；
- 建立中央运行包目录；
- 实现只读 MCP 和服务自检；
- 验证候选运行包边界和资源上限。

### 阶段 2：持久工程绑定

- 增加绑定注册表、真实路径校验和撤销；
- 迁移旧本地路径绑定；
- 保持其他工程扫描功能兼容。

### 阶段 3：已有工程接入

- 实现白名单配置解析器；
- 实现计划、预览、互斥锁、事务写入、备份和回退；
- 接入工程中心状态卡；
- 完成已有工程闭环。

### 阶段 4：新建本地工程

- 实现父目录授权和名称校验；
- 创建空目录和工程档案；
- 复用阶段 3 的接入流程。

### 阶段 5：真实客户端验收

- 分别完成 Codex、Claude Code、Gemini CLI 验收；
- 未具备测试条件的客户端必须标记未实测；
- 完成使用说明和故障恢复说明。

### 后续阶段

- 网页约束治理和提案编辑；
- 正式签名发布与可信更新；
- Git/CI 确定性门禁；
- 多工程批量检查；
- 与项目任务、测试和报告的可选关联。

## 20. Git 检查点

每个阶段使用独立提交：

1. `docs(constraint-hub): define project integration contract`
2. `feat(agent): host read-only constraint hub`
3. `feat(agent): add persistent project bindings`
4. `feat(agent): plan and apply constraint integration`
5. `feat(projects): add constraint integration workflow`
6. `feat(projects): create local project directories`
7. `test(constraint-hub): verify external project clients`

提交前只暂存当前阶段相关文件，不提交运行包缓存、日志、临时备份、用户工程或无关改动。

## 21. 实施前审核门禁

开始生产实现前必须分别完成并记录：

1. 产品审核：新建、已有工程和空白档案是否互不依赖；
2. 架构审核：是否仍保持单一中央约束源和清晰边界；
3. 客户端审核：HTTP MCP 是否经过三客户端实测；
4. 安全审核：目录授权、路径逃逸、回环服务和写入接口是否安全；
5. 数据审核：本机状态、项目声明和工程档案是否无重复事实源；
6. 兼容审核：旧工程、旧绑定、已有 AGENTS 和多 MCP 配置是否保留；
7. 可靠性审核：事务、重启恢复、回退和并发是否闭环；
8. Token 审核：是否保持按任务加载和有界响应；
9. 测试审核：是否覆盖正常、异常、未知格式、边界、跨平台和取消恢复；
10. 交付审核：是否具备独立 Git 检查点、使用说明和明确未完成边界。

任何阻断项未通过时不得进入下一阶段，也不得通过降低检查标准、覆盖用户配置或删除规则获得通过。

## 22. 完成判定

V1 完成必须同时满足：

- 独立于 EmbedKit 仓库的真实工程可以一键生成接入计划；
- 用户确认后只修改白名单文件；
- 原有配置无丢失，冲突时不写入；
- 写入失败可以自动恢复，用户后续修改不会被回退覆盖；
- 至少 Codex 和 Claude Code 完成真实客户端调用；
- Gemini CLI 在具备环境时完成实测，否则明确标记未实测；
- Local Agent 离线不影响工程档案和其他浏览器功能；
- 约束包升级在协议兼容时不需要改写项目；
- Token 预算、会话上限和任务路由继续有效；
- 页面只声明“已配置”“服务已验证”或“客户端已实测”，不把配置成功冒充为 AI 已遵守约束；
- 所有专项测试、前端检查、Agent 测试、生产构建和真实端到端验收通过。
