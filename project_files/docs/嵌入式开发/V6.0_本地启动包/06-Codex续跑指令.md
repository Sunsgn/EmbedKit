# Codex CLI 续跑指令

当前目录为 `D:\python\EmbedKit\docs\嵌入式开发\V6.0_本地启动包`，主机必须是 `ZJZL-20240201AB`。继续 V6.0 实际研发工作，而不是从零生成新方案。

先读取 `out/status.json`、`out/HANDOFF.md`、测试证据和已改源文件；如果缺失则从 `inputs/` 重新建立基线，**不得假定上轮工作已完成**。确认真实 Git/文件状态及工具能力，检查当前任务的验收条件，然后从最近一个已经验证的安全检查点恢复。

按 `inputs/01-V6.0最终实现需求与验收规范.md`、`inputs/02-周末自动化开发智能体总指令.md` 和 `inputs/acceptance/验收矩阵.csv` 持续推进 R0→R6。优先完成可运行程序、负向用例、失败修复和可追溯证据；对无法执行的真实 IAR/Keil/EDA/设备测试标记 `UNAVAILABLE / NOT_RUN / BLOCKED_BY_AUTH`。不要用文件存在证明功能完成。

写入仅限本目录内，不修改权威 `inputs/` 或其它项目，不推送、不烧录、不清理原始数据、不绕过批准。阶段结束重新落盘 `out/status.json`、`out/HANDOFF.md`、`out/test_results.json`，说明当前结果和下一步动作。立即开始执行下一项安全、可验证的未完成任务。
