# EmbedKit Web

EmbedKit 的浏览器工作台，正式部署地址：

<https://sunsgn.github.io/EmbedKit/>

## 本地开发

要求 Node.js 22（Vite 8 至少需要 Node.js 20.19 或 22.12）。

```bash
npm ci
npm run dev
```

前端默认在 `http://localhost:3000/EmbedKit/` 运行。生产构建使用：

本地运行默认关闭 Vite 热更新，避免源码或文档变化自动刷新页面并中断 AI CLI 对话。前端开发时如需热更新，可在启动前显式设置 `EMBEDKIT_ENABLE_DEV_HMR=1`；该开关只影响开发服务器，不影响生产构建。

工程工作台顶部将“AI 工具”和“具体模型”分开配置。模型留空表示使用 CLI 账户或本机配置的系统默认值；显式模型 ID 会按工具分别保存在浏览器本地，并在当前任务结束后通过 Local Agent 建立独立会话。界面不会依据 `/model` 的自然语言回答猜测未公开的内部模型版本。

工程 AI 对话会每 500 毫秒同步 Local Agent 已公开的受限长度输出预览；CLI 只在完整消息事件中提供文本时，界面会从该事件开始显示，而不会伪造 token 流。任务运行中仍可提交最多 8 条修正方向，当前进程不会被暂停或终止，修正会在同一会话的当前轮结束后依次执行。最终回复按 Markdown 结构展示，结论章节高亮，对比表格横向滚动；停止当前任务会同时取消尚未执行的修正队列。

```bash
npm run lint
npm run build
npm run preview
```

## GitHub Pages 部署

- Vite 的正式基路径为 `/EmbedKit/`。
- 应用使用哈希路由，刷新子页面不依赖服务器回退规则。
- 推送到 `main` 后，`.github/workflows/deploy.yml` 会检查代码、构建并发布 `frontend/dist`。
- 仓库 Settings → Pages 的 Source 需要选择 **GitHub Actions**。

GitHub Pages 只托管静态前端。教程、静态分析和纯浏览器工具可以直接使用；串口、原始 TCP/UDP、工程文件与本机工具链等能力需要用户在自己的电脑启动 EmbedKit Local Agent。Local Agent 离线时，线上页面必须保留可浏览能力并明确显示离线状态，不能假装已连接设备。
