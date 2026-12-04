# 项目事实总览

> 本文件记录项目事实，不定义专业规则。只填写当前任务需要的字段；无关`UNKNOWN`不得阻塞任务。每个已确认值必须带来源和适用版本。

## 基本信息

| 项目ID | 产品/板卡 | 当前阶段 | 项目根目录 | 状态 | 来源 |
|---|---|---|---|---|---|
| UNKNOWN | UNKNOWN | UNKNOWN | `.` | UNKNOWN | UNKNOWN |

## 版本对象

| 对象 | 当前版本/标识 | 来源 | 状态 |
|---|---|---|---|
| 源码 | UNKNOWN | Git/文件哈希 | UNKNOWN |
| 固件 | UNKNOWN | 构建信息/哈希 | UNKNOWN |
| 原理图 | UNKNOWN | EDA标题栏/哈希 | UNKNOWN |
| PCB | UNKNOWN | EDA标题栏/哈希 | UNKNOWN |
| BOM | UNKNOWN | 文件版本/哈希 | UNKNOWN |
| 测试程序 | UNKNOWN | 提交/版本 | UNKNOWN |

## 目录映射与局部规则

- 目录映射：`project-framework/现有项目目录映射规则.md`或项目自有映射文件。
- 更具体约束位置：UNKNOWN。
- 明确授权边界：UNKNOWN。
- 已知冲突及决定：无/UNKNOWN。

## 目录框架读取与当前映射

- 目录框架版本：V1.20。
- 目录框架 SHA-256：`096280d215cd0b07ba5e8c03ee27f62a69d59e07106235fc95b9c7a00749e371`。
- 完整读取日期：2026-12-04。
- 整理模式：ORGANIZE。
- 源码与运行边界：`frontend/`、`backend/`、`proxy/`、`constraint-hub/`、`contracts/`、`scripts/` 及根目录必需配置保持原位。
- 项目资料边界：原 `docs/` 整体迁移至 `project_files/docs/`，内部结构不拆分。
- 本机运行日志、缓存、`.work/`、`.worktrees/`、`.tmp/` 保持原位且不纳入项目资料。
