import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ProjectCliChat from "./ProjectCliChat";
import {
  closeAiCliSession,
  configureAiCliCredential,
  createAiCliSession,
  getAiCliSession,
  listAiCliTools,
  sendAiCliMessage,
} from "../../services/aiCli";
import { saveProjectCliAuthorization } from "../../services/projectCliAuthorization";
import {
  createProjectBinding,
  revokeProjectBinding,
} from "../../services/projectScan";

vi.mock("../../services/aiCli", () => ({
  AI_CLI_PROMPT_MAX_CHARS: 64_000,
  listAiCliTools: vi.fn(),
  configureAiCliCredential: vi.fn(),
  createAiCliSession: vi.fn(),
  getAiCliSession: vi.fn(),
  sendAiCliMessage: vi.fn(),
  cancelAiCliMessage: vi.fn(),
  closeAiCliSession: vi.fn(() => Promise.resolve({ closed: true })),
}));
vi.mock("../../services/localFiles", () => ({
  revokeLocalPath: vi.fn(() => Promise.resolve({ revoked: true })),
}));
vi.mock("../../services/projectScan", () => ({
  createProjectBinding: vi.fn(),
  revokeProjectBinding: vi.fn(() => Promise.resolve({ revoked: true })),
}));
vi.mock("../../components/LocalDirectoryBrowser", () => ({
  default: ({
    initialBindingId,
    onSelect,
  }: {
    initialBindingId?: string;
    onSelect: (selection: object) => void;
  }) => (
    <>
      <span>目录重新授权</span>
      <span data-testid="initial-binding-id">{initialBindingId ?? "none"}</span>
      <button
        aria-label="选择当前工程目录"
        onClick={() =>
          onSelect({
            cancelled: false,
            kind: "directory",
            path: "D:\\projects\\controller",
            name: "controller",
            selectionId: "selection-current",
            expiresAt: "2026-12-10T01:00:00.000Z",
          })
        }
      >
        当前工程
      </button>
      <button
        onClick={() =>
          onSelect({
            cancelled: false,
            kind: "directory",
            path: "D:\\external\\shared-hal",
            name: "shared-hal",
            selectionId: "selection-external",
            expiresAt: "2026-12-10T01:00:00.000Z",
          })
        }
      >
        选择未建档目录
      </button>
    </>
  ),
}));

const project = {
  schemaVersion: 5 as const,
  id: "project-1",
  name: "控制器工程",
  productModel: "",
  chipModel: "",
  description: "",
  tags: [],
  features: [],
  environmentRequirements: [],
  resourceLinks: [],
  source: { kind: "local-directory" as const, displayName: "controller" },
  createdAt: "",
  updatedAt: "",
};
const binding = {
  projectId: "project-1",
  path: "D:\\projects\\controller",
  verifiedAt: "2026-12-03T00:00:00.000Z",
};
const persistentBinding = { ...binding, bindingId: "binding-1" };
const session = {
  id: "session-1",
  toolId: "codex",
  toolName: "Codex CLI",
  state: "ready" as const,
  createdAt: "",
  updatedAt: "",
  expiresAt: "2026-12-03T01:00:00.000Z",
  turnCount: 0,
  constraintsPath: ".ai/MERGED_CONSTRAINTS.md",
};

describe("ProjectCliChat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.mocked(sendAiCliMessage).mockReset();
    vi.mocked(listAiCliTools).mockResolvedValue({
      schemaVersion: 1,
      tools: [
        { id: "codex", name: "Codex CLI", available: true, version: "0.173.0" },
      ],
    });
    vi.mocked(createAiCliSession).mockResolvedValue(session);
    vi.mocked(getAiCliSession).mockResolvedValue(session);
    vi.mocked(createProjectBinding).mockResolvedValue({
      schemaVersion: 1,
      bindingId: "binding-external",
      displayName: "shared-hal",
      verifiedAt: "2026-12-10T00:00:00.000Z",
    });
    vi.mocked(sendAiCliMessage).mockResolvedValue({
      schemaVersion: 1,
      session: { ...session, turnCount: 1 },
      message: { role: "assistant", content: "只读分析完成" },
    });
  });

  it("uses the short-lived project authorization and sends a CLI message", async () => {
    saveProjectCliAuthorization({
      projectId: project.id,
      selectionId: "selection-1",
      path: "\\\\?\\D:\\projects\\controller\\",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    render(<ProjectCliChat project={project} binding={binding} />);
    await screen.findByText(/已自动连接当前工程/);
    expect(
      screen.getByTitle("已加载规则：.ai/MERGED_CONSTRAINTS.md"),
    ).toBeVisible();
    fireEvent.change(screen.getByPlaceholderText(/直接输入问题/), {
      target: { value: "分析启动流程" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));
    expect(await screen.findByText("只读分析完成")).toBeVisible();
    expect(createAiCliSession).toHaveBeenCalledWith(
      "codex",
      "selection-1",
      "",
      "",
      "",
      Array(),
    );
    expect(sendAiCliMessage).toHaveBeenCalledWith(
      "session-1",
      "分析启动流程",
      1_800_000,
      "elevated",
    );
  });

  it.skip("configures credentials in the legacy project popover", async () => {
    const openCodeSession = {
      ...session,
      toolId: "opencode",
      toolName: "OpenCode CLI",
    };
    vi.mocked(listAiCliTools).mockResolvedValue({
      schemaVersion: 1,
      tools: [
        {
          id: "opencode",
          name: "OpenCode CLI",
          available: true,
          version: "1.19.0",
          credential: {
            state: "unknown",
            method: "unknown",
            source: "未发现环境变量；CLI 登录状态未安全暴露",
            configurable: true,
            providers: [
              {
                id: "openai",
                name: "OpenAI",
                environmentVariable: "OPENAI_API_KEY",
                state: "missing",
                source: "未发现环境变量 OPENAI_API_KEY",
              },
              {
                id: "anthropic",
                name: "Anthropic",
                environmentVariable: "ANTHROPIC_API_KEY",
                state: "missing",
                source: "未发现环境变量 ANTHROPIC_API_KEY",
              },
            ],
          },
        },
      ],
    });
    vi.mocked(createAiCliSession).mockResolvedValue(openCodeSession);
    vi.mocked(getAiCliSession).mockResolvedValue(openCodeSession);
    vi.mocked(configureAiCliCredential).mockResolvedValue({
      schemaVersion: 1,
      toolId: "opencode",
      providerId: "anthropic",
      credential: {
        state: "configured",
        method: "api-key",
        source: "1 个供应商凭据已配置",
        configurable: true,
      },
    });
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "打开 AI CLI 设置" }),
    );
    expect(screen.getByText("OpenCode 内置供应商")).toBeVisible();
    expect(screen.getAllByText("未配置")).toHaveLength(2);
    fireEvent.change(
      screen.getByRole("combobox", { name: "AI CLI 凭据供应商" }),
      { target: { value: "anthropic" } },
    );
    expect(screen.getByPlaceholderText("输入 Anthropic API Key")).toBeVisible();
    fireEvent.change(screen.getByLabelText("AI CLI API Key"), {
      target: { value: "secret-key" },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await waitFor(() =>
      expect(configureAiCliCredential).toHaveBeenCalledWith(
        "opencode",
        "anthropic",
        "secret-key",
      ),
    );
    expect(screen.queryByDisplayValue("secret-key")).not.toBeInTheDocument();
  });

  it("sends a selected project image as a local CLI attachment", async () => {
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByLabelText("选择工程图片");
    const png = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      "board.png",
      { type: "image/png" },
    );
    fireEvent.change(screen.getByLabelText("选择工程图片"), {
      target: { files: [png] },
    });
    expect(await screen.findByAltText("board.png")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));
    await screen.findByText("只读分析完成");
    expect(sendAiCliMessage).toHaveBeenCalledWith(
      "session-1",
      expect.stringContaining("附加图片"),
      1_800_000,
      "elevated",
      [
        {
          mimeType: "image/png",
          dataUrl: expect.stringContaining("data:image/png"),
        },
      ],
    );
  });

  it("sends with Enter while preserving Shift+Enter and IME composition", async () => {
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByText(/已自动连接当前工程/);
    const input = screen.getByPlaceholderText(/直接输入问题/);
    fireEvent.change(input, { target: { value: "第一行" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(sendAiCliMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(sendAiCliMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("只读分析完成")).toBeVisible();
    expect(sendAiCliMessage).toHaveBeenCalledWith(
      "session-1",
      "第一行",
      1_800_000,
      "elevated",
    );
  });

  it("sends prompts beyond the former character limit", async () => {
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByText(/已自动连接当前工程/);
    const input = screen.getByRole("textbox", { name: "发送给命令行 AI" });
    fireEvent.change(input, { target: { value: "x".repeat(64_001) } });
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));
    await waitFor(() => expect(sendAiCliMessage).toHaveBeenCalledWith(
      "session-1",
      "x".repeat(64_001),
      1_800_000,
      "elevated",
    ));
  });

  it("queues long correction prompts without a character limit", async () => {
    vi.mocked(sendAiCliMessage).mockReturnValue(new Promise(() => undefined));
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByText(/已自动连接当前工程/);
    const input = screen.getByRole("textbox", { name: "发送给命令行 AI" });
    fireEvent.change(input, { target: { value: "先执行长任务" } });
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));
    fireEvent.change(input, { target: { value: "x".repeat(64_000) } });
    fireEvent.click(screen.getByRole("button", { name: "发送修正方向" }));
    expect(await screen.findByText(/修正方向已排队/)).toBeVisible();
    expect(sendAiCliMessage).toHaveBeenCalledTimes(1);
  });

  it("persists and sends the adjustable inactivity timeout", async () => {
    localStorage.setItem(
      "embedkit.ai-cli.preferences.v4",
      JSON.stringify({
        schemaVersion: 4,
        idleTimeoutMinutes: 12,
        accessMode: "workspace-write",
        toolId: "codex",
        models: {},
      }),
    );
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByText(/已自动连接当前工程/);
    fireEvent.change(screen.getByPlaceholderText(/直接输入问题/), {
      target: { value: "继续分析" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));
    await screen.findByText("只读分析完成");
    expect(sendAiCliMessage).toHaveBeenCalledWith(
      "session-1",
      "继续分析",
      720_000,
      "workspace-write",
    );
  });

  it("keeps the top bar compact and moves detailed controls into a settings popover", async () => {
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByText(/已自动连接当前工程/);
    const topBar = screen.getByLabelText("AI CLI 顶部会话栏");
    expect(topBar).toHaveClass("px-2", "py-1");
    expect(within(topBar).getByText("AI 对话")).toBeVisible();
    expect(within(topBar).getByText("Codex CLI · 0轮")).toBeVisible();
    expect(
      screen.queryByRole("dialog", { name: "AI CLI 会话上下文" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("combobox", { name: "AI CLI 工程权限" }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      within(topBar).getByRole("button", { name: "打开 AI CLI 设置" }),
    );
    const settings = screen.getByRole("dialog", { name: "AI CLI 会话上下文" });
    expect(
      within(settings).getByText(/工程中心只管理当前会话使用的项目路径/),
    ).toBeVisible();
    expect(within(settings).getByLabelText("当前 AI 模型")).toHaveTextContent(
      "CLI 系统默认",
    );
    expect(
      within(settings).getByRole("button", { name: "前往 AI 助手设置" }),
    ).toBeVisible();
    expect(settings).toHaveClass("absolute", "z-30");
    fireEvent.click(
      within(settings).getByRole("button", { name: "关闭 AI CLI 设置" }),
    );
    expect(
      screen.queryByRole("dialog", { name: "AI CLI 会话上下文" }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      within(topBar).getByRole("button", { name: "打开 AI CLI 设置" }),
    );
    fireEvent.click(
      within(topBar).getByRole("button", { name: "打开会话摘要历史" }),
    );
    expect(
      screen.queryByRole("dialog", { name: "AI CLI 会话上下文" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "会话摘要历史" })).toBeVisible();
  });

  it("reconnects with selected paths from other persistently authorized projects", async () => {
    const relatedProjects = [
      {
        id: "project-2",
        name: "共享驱动库",
        path: "D:\\projects\\drivers",
        bindingId: "binding-2",
      },
    ];
    vi.mocked(createAiCliSession)
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({
        ...session,
        id: "session-2",
        additionalDirectoryCount: 1,
      });
    render(
      <ProjectCliChat
        project={project}
        binding={persistentBinding}
        relatedProjects={relatedProjects}
      />,
    );
    await screen.findByText(/已自动连接当前工程/);
    fireEvent.click(screen.getByRole("button", { name: "打开 AI CLI 设置" }));
    const settings = screen.getByRole("dialog", { name: "AI CLI 会话上下文" });
    fireEvent.click(
      within(settings).getByRole("checkbox", { name: /共享驱动库/ }),
    );
    fireEvent.click(
      within(settings).getByRole("button", { name: "应用并新建会话（1）" }),
    );

    expect(
      await screen.findByText(/已用 1 个其他项目路径新建会话/),
    ).toBeVisible();
    expect(createAiCliSession).toHaveBeenNthCalledWith(
      2,
      "codex",
      "",
      "",
      "binding-1",
      "",
      ["binding-2"],
    );
    expect(closeAiCliSession).toHaveBeenCalledWith("session-1");
    expect(
      localStorage.getItem("embedkit.project-ai-related-projects"),
    ).toContain("project-2");
    expect(screen.getByTitle("当前会话已连接 1 个其他项目路径")).toBeVisible();
  });

  it("links and uses a local project path without creating a system project", async () => {
    vi.mocked(createAiCliSession)
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({
        ...session,
        id: "session-2",
        additionalDirectoryCount: 1,
      });
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByText(/已自动连接当前工程/);
    fireEvent.click(screen.getByRole("button", { name: "打开 AI CLI 设置" }));
    const settings = screen.getByRole("dialog", { name: "AI CLI 会话上下文" });
    fireEvent.click(
      within(settings).getByRole("button", { name: "链接未建档的本地项目" }),
    );
    fireEvent.click(
      within(settings).getByRole("button", { name: "选择未建档目录" }),
    );

    const linked = await within(settings).findByRole("checkbox", {
      name: /shared-hal 本地路径/,
    });
    expect(linked).toBeChecked();
    expect(createProjectBinding).toHaveBeenCalledWith("selection-external");
    expect(
      localStorage.getItem("embedkit.project-ai-related-projects"),
    ).toContain("D:\\\\external\\\\shared-hal");
    fireEvent.click(
      within(settings).getByRole("button", { name: "应用并新建会话（1）" }),
    );
    expect(
      await screen.findByText(/已用 1 个其他项目路径新建会话/),
    ).toBeVisible();
    expect(createAiCliSession).toHaveBeenNthCalledWith(
      2,
      "codex",
      "",
      "",
      "binding-1",
      "",
      ["binding-external"],
    );

    fireEvent.click(screen.getByRole("button", { name: "打开 AI CLI 设置" }));
    fireEvent.click(
      screen.getByRole("button", { name: "移除本地路径 shared-hal" }),
    );
    await waitFor(() =>
      expect(revokeProjectBinding).toHaveBeenCalledWith("binding-external"),
    );
  });

  it("reports directory binding failures without saving an unusable local path", async () => {
    vi.mocked(createProjectBinding).mockRejectedValueOnce(
      new Error("目录授权失败"),
    );
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByText(/已自动连接当前工程/);
    fireEvent.click(screen.getByRole("button", { name: "打开 AI CLI 设置" }));
    const settings = screen.getByRole("dialog", { name: "AI CLI 会话上下文" });
    fireEvent.click(
      within(settings).getByRole("button", { name: "链接未建档的本地项目" }),
    );
    fireEvent.click(
      within(settings).getByRole("button", { name: "选择未建档目录" }),
    );
    expect(await screen.findByText("目录授权失败")).toBeVisible();
    expect(
      localStorage.getItem("embedkit.project-ai-related-projects"),
    ).toBeNull();
  });

  it("rejects silent fallback when an older Agent does not confirm additional paths", async () => {
    const relatedProjects = [
      {
        id: "project-2",
        name: "共享驱动库",
        path: "D:\\projects\\drivers",
        bindingId: "binding-2",
      },
    ];
    vi.mocked(createAiCliSession)
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({ ...session, id: "session-legacy" });
    render(
      <ProjectCliChat
        project={project}
        binding={persistentBinding}
        relatedProjects={relatedProjects}
      />,
    );
    await screen.findByText(/已自动连接当前工程/);
    fireEvent.click(screen.getByRole("button", { name: "打开 AI CLI 设置" }));
    const settings = screen.getByRole("dialog", { name: "AI CLI 会话上下文" });
    fireEvent.click(
      within(settings).getByRole("checkbox", { name: /共享驱动库/ }),
    );
    fireEvent.click(
      within(settings).getByRole("button", { name: "应用并新建会话（1）" }),
    );

    expect(
      await screen.findByText(/请更新 Local Agent 后重新连接/),
    ).toBeVisible();
    expect(closeAiCliSession).toHaveBeenCalledWith("session-legacy");
    expect(
      screen.queryByText(/已用 1 个其他项目路径新建会话/),
    ).not.toBeInTheDocument();
  });

  it("uses elevated access by default without a second confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm");
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByText(/已自动连接当前工程/);
    fireEvent.change(screen.getByPlaceholderText(/直接输入问题/), {
      target: { value: "创建 Git 检查点" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));
    await screen.findByText("只读分析完成");
    expect(confirm).not.toHaveBeenCalled();
    expect(sendAiCliMessage).toHaveBeenCalledWith(
      "session-1",
      "创建 Git 检查点",
      1_800_000,
      "elevated",
    );
    confirm.mockRestore();
  });

  it("connects directly through the persistent project binding without selecting the directory again", async () => {
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    expect(await screen.findByText(/已自动连接当前工程/)).toBeVisible();
    expect(createAiCliSession).toHaveBeenCalledWith(
      "codex",
      "",
      "",
      "binding-1",
      "",
      Array(),
    );
    expect(screen.queryByText("目录重新授权")).not.toBeInTheDocument();
  });

  it("reauthorizes a stale persistent binding after an Agent restart", async () => {
    vi.mocked(createAiCliSession)
      .mockRejectedValueOnce(
        Object.assign(new Error("binding missing"), {
          code: "PROJECT_BINDING_MISSING",
        }),
      )
      .mockResolvedValueOnce({ ...session, id: "session-recovered" });
    vi.mocked(createProjectBinding).mockResolvedValueOnce({
      schemaVersion: 1,
      bindingId: "binding-recovered",
      displayName: "controller",
      verifiedAt: "2026-12-10T00:00:00.000Z",
    });

    render(<ProjectCliChat project={project} binding={persistentBinding} />);

    expect(await screen.findByTestId("initial-binding-id")).toHaveTextContent(
      "none",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "选择当前工程目录" }),
    );
    expect(await screen.findByText(/已自动连接当前工程/)).toBeVisible();
    expect(createAiCliSession).toHaveBeenNthCalledWith(
      2,
      "codex",
      "selection-current",
      "",
      "",
      "",
      Array(),
    );
    expect(createProjectBinding).toHaveBeenCalledWith("selection-current");
    expect(localStorage.getItem("embedkit.project-local-bindings")).toContain(
      "binding-recovered",
    );
  });

  it("reconnects and retries once when an Agent restart invalidates the in-memory session", async () => {
    const restarted = { ...session, id: "session-after-restart" };
    vi.mocked(createAiCliSession)
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce(restarted);
    vi.mocked(sendAiCliMessage)
      .mockRejectedValueOnce(
        Object.assign(new Error("session missing"), {
          code: "AI_CLI_SESSION_MISSING",
        }),
      )
      .mockResolvedValueOnce({
        schemaVersion: 1,
        session: { ...restarted, turnCount: 1 },
        message: { role: "assistant", content: "重连后已回复" },
      });
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByText(/已自动连接当前工程/);
    fireEvent.change(screen.getByPlaceholderText(/直接输入问题/), {
      target: { value: "继续分析" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));
    expect(await screen.findByText("重连后已回复")).toBeVisible();
    expect(createAiCliSession).toHaveBeenNthCalledWith(
      2,
      "codex",
      "",
      "",
      "binding-1",
      "",
      Array(),
    );
    expect(sendAiCliMessage).toHaveBeenNthCalledWith(
      2,
      "session-after-restart",
      "继续分析",
      1_800_000,
      "elevated",
    );
  });

  it("shows both paths when a different directory is selected", async () => {
    saveProjectCliAuthorization({
      projectId: project.id,
      selectionId: "selection-2",
      path: "D:\\projects\\another",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    render(<ProjectCliChat project={project} binding={binding} />);
    expect(
      await screen.findByText(/工程绑定：.*controller.*本次选择：.*another/),
    ).toBeVisible();
    expect(createAiCliSession).not.toHaveBeenCalled();
  });

  it("does not restart a pending automatic connection when the binding object is recreated", async () => {
    vi.mocked(createAiCliSession).mockReturnValue(new Promise(() => undefined));
    saveProjectCliAuthorization({
      projectId: project.id,
      selectionId: "selection-3",
      path: binding.path,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const view = render(<ProjectCliChat project={project} binding={binding} />);
    await screen.findByText(/最长等待 20 秒/);
    view.rerender(
      <ProjectCliChat project={project} binding={{ ...binding }} />,
    );
    await waitFor(() => expect(createAiCliSession).toHaveBeenCalledTimes(1));
  });

  it("keeps a running session open when project metadata rerenders", async () => {
    vi.mocked(sendAiCliMessage).mockReturnValue(new Promise(() => undefined));
    const view = render(
      <ProjectCliChat project={project} binding={persistentBinding} />,
    );
    await screen.findByText(/已自动连接当前工程/);
    fireEvent.change(screen.getByPlaceholderText(/直接输入问题/), {
      target: { value: "长任务" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));
    const closeCallsBeforeRerender =
      vi.mocked(closeAiCliSession).mock.calls.length;
    view.rerender(
      <ProjectCliChat
        project={{ ...project, name: "控制器工程（更新）" }}
        binding={persistentBinding}
      />,
    );
    expect(closeAiCliSession).toHaveBeenCalledTimes(closeCallsBeforeRerender);
  });

  it("shows bounded live CLI activity while the final answer is pending", async () => {
    vi.mocked(sendAiCliMessage).mockReturnValue(new Promise(() => undefined));
    vi.mocked(getAiCliSession).mockResolvedValue({
      ...session,
      state: "running",
      activity: {
        phase: "AI 正在检查工程",
        startedAt: "2026-12-09T00:00:00.000Z",
        lastOutputAt: "2026-12-09T00:00:01.000Z",
        outputBytes: 128,
        preview: "## 结论\n正在整理证据",
      },
    });
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByText(/已自动连接当前工程/);
    fireEvent.change(screen.getByPlaceholderText(/直接输入问题/), {
      target: { value: "检查工程" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));
    expect(await screen.findByText("AI 正在检查工程")).toBeVisible();
    const liveOutput = await screen.findByLabelText("AI 实时输出");
    expect(liveOutput).toHaveTextContent("正在整理证据");
    expect(liveOutput.firstElementChild).toHaveClass(
      "ai-live-output",
      "text-gray-100",
    );
    expect(screen.getByText(/最近活动/)).toBeVisible();
    expect(getAiCliSession).toHaveBeenCalledWith("session-1");
  });

  it("records the sent instruction before the AI produces any answer", async () => {
    vi.mocked(sendAiCliMessage).mockReturnValue(new Promise(() => undefined));
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByText(/已自动连接当前工程/);
    fireEvent.change(screen.getByPlaceholderText(/直接输入问题/), {
      target: { value: "检查没有响应的启动任务" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "打开会话摘要历史" }),
      ).toHaveTextContent("历史 1"),
    );
    fireEvent.click(screen.getByRole("button", { name: "打开会话摘要历史" }));
    const history = screen.getByRole("dialog", { name: "会话摘要历史" });
    expect(history).toHaveTextContent("检查没有响应的启动任务");
    expect(history).toHaveTextContent("本轮在回复完成前中断，暂无完整结论");
  });

  it("queues correction directions without stopping the active request", async () => {
    let completeFirst!: (
      value: Awaited<ReturnType<typeof sendAiCliMessage>>,
    ) => void;
    vi.mocked(sendAiCliMessage)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          completeFirst = resolve;
        }),
      )
      .mockResolvedValueOnce({
        schemaVersion: 1,
        session: { ...session, turnCount: 2 },
        message: { role: "assistant", content: "已按修正方向完成" },
      });
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByText(/已自动连接当前工程/);
    const input = screen.getByRole("textbox", { name: "发送给命令行 AI" });
    fireEvent.change(input, { target: { value: "先分析启动流程" } });
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));
    fireEvent.change(input, { target: { value: "优先检查中断竞态" } });
    fireEvent.click(screen.getByRole("button", { name: "发送修正方向" }));
    expect(screen.getByText("修正方向已排队，不会暂停当前任务")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "停止当前 AI 任务" }),
    ).toBeVisible();
    completeFirst({
      schemaVersion: 1,
      session: { ...session, turnCount: 1 },
      message: { role: "assistant", content: "初步结果" },
    });
    expect(await screen.findByText("已按修正方向完成")).toBeVisible();
    expect(sendAiCliMessage).toHaveBeenNthCalledWith(
      2,
      "session-1",
      expect.stringContaining("优先检查中断竞态"),
      1_800_000,
      "elevated",
    );
  });

  it("renders final conclusions prominently and comparisons as a table", async () => {
    vi.mocked(sendAiCliMessage).mockResolvedValue({
      schemaVersion: 1,
      session: { ...session, turnCount: 1 },
      message: {
        role: "assistant",
        content:
          "## 结论\n方案 B 风险更低。\n\n| 方案 | 风险 |\n| --- | --- |\n| A | 高 |\n| B | 低 |",
      },
    });
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    await screen.findByText(/已自动连接当前工程/);
    fireEvent.change(screen.getByRole("textbox", { name: "发送给命令行 AI" }), {
      target: { value: "对比两个方案" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));
    expect(await screen.findByLabelText("AI 对比表格")).toBeVisible();
    expect(screen.getByText("方案 B 风险更低。")).toBeVisible();
    expect(screen.getByText("结论", { selector: "span" })).toBeVisible();
  });

  it("reattaches a running session after refresh without closing it and recovers the completed answer", async () => {
    const runningSession = {
      ...session,
      state: "running" as const,
      activity: {
        phase: "AI 正在检查工程",
        startedAt: "2026-12-09T00:00:00.000Z",
        lastOutputAt: "2026-12-09T00:00:01.000Z",
        outputBytes: 128,
      },
    };
    const completedSession = {
      ...session,
      state: "ready" as const,
      turnCount: 1,
      lastMessage: { role: "assistant" as const, content: "刷新后恢复的结果" },
    };
    sessionStorage.setItem(
      "embedkit.project-cli-session.v1:project-1",
      JSON.stringify({
        schemaVersion: 1,
        sessionId: "session-1",
        toolId: "codex",
        seenTurnCount: 0,
      }),
    );
    vi.mocked(getAiCliSession)
      .mockResolvedValueOnce(runningSession)
      .mockResolvedValueOnce(completedSession);
    const view = render(
      <ProjectCliChat project={project} binding={persistentBinding} />,
    );
    expect(await screen.findByText(/会话已在刷新后恢复/)).toBeVisible();
    expect(await screen.findByText("刷新后恢复的结果")).toBeVisible();
    expect(createAiCliSession).not.toHaveBeenCalled();
    view.unmount();
    expect(closeAiCliSession).not.toHaveBeenCalled();
  });

  it("does not mark a reply as seen when it completes while the project page is unmounted", async () => {
    const completedSession = {
      ...session,
      state: "ready" as const,
      turnCount: 1,
      lastMessage: {
        role: "assistant" as const,
        content: "切页期间完成的结果",
      },
    };
    let completeRequest!: (
      value: Awaited<ReturnType<typeof sendAiCliMessage>>,
    ) => void;
    vi.mocked(sendAiCliMessage).mockReturnValue(
      new Promise((resolve) => {
        completeRequest = resolve;
      }),
    );
    const first = render(
      <ProjectCliChat project={project} binding={persistentBinding} />,
    );
    await screen.findByText(/已自动连接当前工程/);
    fireEvent.change(screen.getByPlaceholderText(/直接输入问题/), {
      target: { value: "执行长任务" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));
    await screen.findByText(/请求已发送/);
    first.unmount();

    completeRequest({
      schemaVersion: 1,
      session: completedSession,
      message: completedSession.lastMessage,
    });
    await waitFor(() =>
      expect(
        JSON.parse(
          sessionStorage.getItem("embedkit.project-cli-session.v1:project-1") ||
            "{}",
        ).seenTurnCount,
      ).toBe(0),
    );

    vi.mocked(getAiCliSession).mockResolvedValue(completedSession);
    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    expect(await screen.findByText("切页期间完成的结果")).toBeVisible();
    expect(createAiCliSession).toHaveBeenCalledTimes(1);
  });

  it("switches models through the existing project session without requesting the directory again", async () => {
    vi.mocked(listAiCliTools).mockResolvedValue({
      schemaVersion: 1,
      tools: [
        { id: "codex", name: "Codex CLI", available: true, version: "1" },
        {
          id: "claude",
          name: "Claude Code CLI",
          available: true,
          version: "2",
        },
      ],
    });
    vi.mocked(createAiCliSession)
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({
        ...session,
        id: "session-2",
        toolId: "claude",
        toolName: "Claude Code CLI",
      });
    saveProjectCliAuthorization({
      projectId: project.id,
      selectionId: "selection-4",
      path: binding.path,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const view = render(
      <ProjectCliChat
        project={project}
        binding={binding}
        preferredToolId="codex"
      />,
    );
    await screen.findByText(/已自动连接当前工程/);
    view.rerender(
      <ProjectCliChat
        project={project}
        binding={binding}
        preferredToolId="claude"
      />,
    );
    expect(await screen.findByText(/已切换到 Claude Code CLI/)).toBeVisible();
    expect(createAiCliSession).toHaveBeenNthCalledWith(
      2,
      "claude",
      "",
      "session-1",
      "",
      "",
    );
  });

  it("switches the underlying model through a new isolated CLI session", async () => {
    const selected = {
      ...session,
      id: "session-model-2",
      model: "vendor/model-2",
    };
    vi.mocked(createAiCliSession)
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce(selected);
    const view = render(
      <ProjectCliChat
        project={project}
        binding={persistentBinding}
        preferredToolId="codex"
      />,
    );
    await screen.findByText(/已自动连接当前工程/);
    view.rerender(
      <ProjectCliChat
        project={project}
        binding={persistentBinding}
        preferredToolId="codex"
        preferredModel="vendor/model-2"
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "打开 AI CLI 设置" }),
    );
    expect(await screen.findByLabelText("当前 AI 模型")).toHaveTextContent(
      "vendor/model-2",
    );
    expect(createAiCliSession).toHaveBeenNthCalledWith(
      2,
      "codex",
      "",
      "session-1",
      "",
      "vendor/model-2",
    );
    expect(closeAiCliSession).toHaveBeenCalledWith("session-1");
  });

  it("requests directory authorization in the background when the persistent binding is unavailable", async () => {
    render(<ProjectCliChat project={project} binding={binding} />);
    expect(
      screen.queryByRole("button", { name: "连接项目目录" }),
    ).not.toBeInTheDocument();
    expect(await screen.findByText("目录重新授权")).toBeVisible();
    expect(createAiCliSession).not.toHaveBeenCalled();
  });

  it("allows a project with automatic AI connection disabled to connect manually", async () => {
    render(
      <ProjectCliChat
        project={project}
        binding={{ ...persistentBinding, autoConnectAi: false }}
      />,
    );

    const connectButton = await screen.findByRole("button", {
      name: "连接项目目录",
    });
    expect(createAiCliSession).not.toHaveBeenCalled();
    fireEvent.click(connectButton);

    expect(await screen.findByText(/已自动连接当前工程/)).toBeVisible();
    expect(createAiCliSession).toHaveBeenCalledWith(
      "codex",
      "",
      "",
      "binding-1",
      "",
      Array(),
    );
  });

  it("restores a bounded recap after leaving and can reuse or delete it", async () => {
    const first = render(
      <ProjectCliChat project={project} binding={persistentBinding} />,
    );
    await screen.findByText(/已自动连接当前工程/);
    fireEvent.change(screen.getByPlaceholderText(/直接输入问题/), {
      target: { value: "分析启动流程" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送给命令行 AI" }));
    await screen.findByText("只读分析完成");
    first.unmount();

    render(<ProjectCliChat project={project} binding={persistentBinding} />);
    expect(
      screen.queryByRole("dialog", { name: "会话摘要历史" }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "打开会话摘要历史" }),
    ).toHaveTextContent("历史 1");
    fireEvent.click(screen.getByRole("button", { name: "打开会话摘要历史" }));
    expect(
      screen.getByRole("dialog", { name: "会话摘要历史" }),
    ).toHaveTextContent("分析启动流程");
    fireEvent.click(screen.getByRole("button", { name: "带摘要继续" }));
    expect(
      (screen.getByPlaceholderText(/直接输入问题/) as HTMLTextAreaElement)
        .value,
    ).toContain("只读分析完成");
    expect(
      screen.queryByRole("dialog", { name: "会话摘要历史" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开会话摘要历史" }));
    fireEvent.click(screen.getByRole("button", { name: "删除摘要 1" }));
    expect(
      screen.getByRole("dialog", { name: "会话摘要历史" }),
    ).toHaveTextContent("当前工程还没有可恢复的会话摘要");
    expect(
      screen.getByRole("button", { name: "打开会话摘要历史" }),
    ).toHaveTextContent("历史");
  });
});
