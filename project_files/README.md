# EmbedKit 项目资料

本目录集中保存不属于运行源码边界的项目资料。

- `docs/`：产品规划、架构、开发说明、测试与发布资料，以及嵌入式工程参考文档。
- 源码、测试、构建脚本和运行配置继续保留在仓库根目录对应模块中，以维持现有开发、Local Agent 与 GitHub Pages 工作流。
- 运行日志、缓存、临时工作目录和托管 worktree 不属于项目资料，未迁入本目录。

前端通过 `frontend/vite.config.ts` 在构建时读取部分 Markdown；移动 `docs/` 后必须同步维护该入口及 Constraint Hub 的权威资料路径。

本次整理的映射、完整性和验证状态见 [DIRECTORY_MIGRATION_20261204.md](./DIRECTORY_MIGRATION_20261204.md)。
