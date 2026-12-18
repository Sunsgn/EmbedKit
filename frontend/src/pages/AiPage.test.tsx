import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AiPage from "./AiPage";
import {
  detectLocalServers,
  loadStoredAiConfig,
  persistAiConfig,
  streamAiResponse,
} from "../services/aiService";
import { configureAiCliCredential, discoverAiCliModels, inspectAiCliAuth, launchAiCliAuth, listAiCliTools } from "../services/aiCli";
import { clearAiCliPreferences } from "../services/aiCliPreferences";

vi.mock("../services/aiService", () => ({
  clearStoredAiConfig: vi.fn(),
  detectLocalServers: vi.fn(),
  loadStoredAiConfig: vi.fn(() => null),
  localProxyUrl: (target: string) => `http://127.0.0.1:9999/proxy/${target}`,
  persistAiConfig: vi.fn(),
  streamAiResponse: vi.fn(),
}));

vi.mock("../services/aiCli", () => ({
  listAiCliTools: vi.fn(),
  discoverAiCliModels: vi.fn(),
  inspectAiCliAuth: vi.fn(),
  launchAiCliAuth: vi.fn(),
  configureAiCliCredential: vi.fn(),
}));
vi.mock("../services/aiCliPreferences", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../services/aiCliPreferences")>();
  return { ...actual, clearAiCliPreferences: vi.fn() };
});

describe("AiPage local Ollama availability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.location.hash = "";
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    localStorage.clear();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    vi.mocked(loadStoredAiConfig).mockReturnValue(null);
    vi.mocked(listAiCliTools).mockResolvedValue({
      schemaVersion: 1,
      tools: [
        {
          id: "opencode",
          name: "OpenCode CLI",
          available: true,
          officialAuth: true,
          version: "1.2.3",
        },
      ],
    });
    vi.mocked(discoverAiCliModels).mockResolvedValue({
      schemaVersion: 1,
      toolId: "opencode",
      command: "models",
      models: ["ebest-qwen/qwen3.6-35b-a3b", "openai/gpt-5.4", "zhipuai/glm-4.5", "zhipuai/glm-4.5-air", "alibaba-cn/qwen-plus"],
      stdout: "ebest-qwen/qwen3.6-35b-a3b\nopenai/gpt-5.4\nzhipuai/glm-4.5\nzhipuai/glm-4.5-air\nalibaba-cn/qwen-plus\n",
      executedAt: "2026-12-12T10:00:00.000Z",
      truncated: false,
    });
    vi.mocked(inspectAiCliAuth).mockResolvedValue({ schemaVersion: 1, toolId: "opencode", command: "auth list", stdout: "Credentials\n0 credentials\nEnvironment\nOpenAI OPENAI_API_KEY\n", exitCode: 0, executedAt: "2026-12-12T10:00:00.000Z" });
    vi.mocked(launchAiCliAuth).mockResolvedValue({ schemaVersion: 1, toolId: "opencode", command: "auth login", launchedAt: "2026-12-12T10:00:00.000Z" });
    vi.mocked(detectLocalServers).mockResolvedValue([
      {
        name: "Ollama",
        url: "http://localhost:11434",
        chatUrl: "http://localhost:11434/v1/chat/completions",
        models: [],
      },
    ]);
  });

  it("defaults to the web API and enables real requests only after a key is configured", () => {
    render(<AiPage />);

    expect(screen.getByText(/默认使用云端网页 API/)).toBeVisible();
    expect(
      screen.getByText(/云端模式：当前对话和你主动选择的图片/),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "配置 AI 服务" })).toBeVisible();
    fireEvent.change(
      screen.getByPlaceholderText("问我关于嵌入式开发的问题..."),
      { target: { value: "分析这段代码" } },
    );
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
    expect(detectLocalServers).not.toHaveBeenCalled();
    expect(streamAiResponse).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTitle("AI 设置"));
    expect(screen.getByText("云端优先")).toBeVisible();
    expect(screen.getByLabelText("模型")).toHaveValue("openrouter/free");
    expect(
      screen.getByRole("link", { name: "免费登录并获取 OpenRouter API Key" }),
    ).toHaveAttribute("href", "https://openrouter.ai/keys");
    fireEvent.change(screen.getByPlaceholderText("输入 OpenRouter API Key"), {
      target: { value: "sk-or-test-1234567890" },
    });
    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
  });

  it("migrates the previous generated Ollama default to the web-first configuration", () => {
    vi.mocked(loadStoredAiConfig).mockReturnValue({
      provider: "local",
      model: "qwen2.5:7b",
      apiKey: "",
      customEndpoint:
        "http://127.0.0.1:9999/proxy/http://localhost:11434/v1/chat/completions",
    });
    render(<AiPage />);

    expect(detectLocalServers).not.toHaveBeenCalled();
    expect(
      screen.getByText(/云端模式：当前对话和你主动选择的图片/),
    ).toBeVisible();
  });

  it("preserves an explicit schema v3 default Ollama configuration after reopening", async () => {
    vi.mocked(loadStoredAiConfig).mockReturnValue({
      schemaVersion: 3,
      provider: "local",
      model: "qwen2.5:7b",
      apiKey: "",
      customEndpoint:
        "http://127.0.0.1:9999/proxy/http://localhost:11434/v1/chat/completions",
      localProfiles: {},
    });
    vi.mocked(detectLocalServers).mockResolvedValue([
      {
        name: "Ollama",
        url: "http://localhost:11434",
        chatUrl: "http://localhost:11434/v1/chat/completions",
        models: [{ id: "qwen2.5:7b", name: "qwen2.5:7b" }],
      },
    ]);
    render(<AiPage />);
    expect(await screen.findByText(/Ollama: qwen2.5:7b/)).toBeVisible();
  });

  it("detects and clears local AI CLI configuration from optional AI settings", async () => {
    render(<AiPage />);
    fireEvent.click(screen.getByTitle("AI 设置"));

    expect((await screen.findAllByText("OpenCode CLI"))[0]).toBeVisible();
    expect(screen.getByText("1.2.3")).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", {
        name: "删除 AI CLI 本地配置（工具、模型、权限和超时）",
      }),
    );
    expect(clearAiCliPreferences).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "删除全部 API 配置" }),
    ).toBeVisible();
  });

  it("lists detected CLIs first and configures only the selected CLI", async () => {
    vi.mocked(listAiCliTools).mockResolvedValue({
      schemaVersion: 1,
      tools: [
        { id: "codex", name: "Codex CLI", available: true, officialAuth: true, customProvider: true, availableModels: ["gateway/model-a", "gateway/model-b"], modelCatalogSource: "local-cache", version: "0.173.0" },
        {
          id: "claude",
          name: "Claude Code CLI",
          available: true,
          officialAuth: true,
          version: "2.1.323",
        },
        {
          id: "opencode",
          name: "OpenCode CLI",
          available: true,
          officialAuth: true,
          version: "1.19.0",
          credential: {
            state: "unknown",
            method: "unknown",
            source: "未发现凭据",
            configurable: true,
            providers: [
              { id: "openai", name: "OpenAI", environmentVariable: "OPENAI_API_KEY", state: "missing", source: "未配置" },
              { id: "zhipuai", name: "智谱 AI", environmentVariable: "ZHIPU_API_KEY", state: "missing", source: "未配置" },
              { id: "alibaba-cn", name: "通义千问（中国）", environmentVariable: "DASHSCOPE_API_KEY", state: "missing", source: "未配置" },
            ],
          },
        },
      ],
    });
    render(<AiPage />);
    fireEvent.click(screen.getByTitle("AI 设置"));

    const choices = await screen.findAllByRole("radio");
    expect(choices).toHaveLength(3);
    fireEvent.click(screen.getByRole("radio", { name: /Claude Code CLI/ }));
    expect(screen.getByLabelText("所选 AI CLI 配置")).toHaveTextContent(
      "Claude Code CLI",
    );
    expect(screen.getByLabelText("AI CLI 官方认证")).toHaveTextContent(
      "Claude Code CLI 官方认证流程",
    );
    fireEvent.click(screen.getByRole("button", { name: "刷新官方认证状态" }));
    await waitFor(() => expect(inspectAiCliAuth).toHaveBeenCalledWith("claude"));
    fireEvent.click(screen.getByRole("button", { name: "打开官方登录" }));
    await waitFor(() => expect(launchAiCliAuth).toHaveBeenCalledWith("claude"));
    fireEvent.change(screen.getByLabelText("所选 AI CLI 模型 ID"), {
      target: { value: "claude-sonnet" },
    });
    fireEvent.blur(screen.getByLabelText("所选 AI CLI 模型 ID"));
    expect(
      JSON.parse(
        localStorage.getItem("embedkit.ai-cli.preferences.v4") || "{}",
      ),
    ).toMatchObject({ toolId: "claude", models: { claude: "claude-sonnet" } });
    expect(
      screen.getByText(/工程中心只读取这里保存的工具、模型、权限和超时/),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("radio", { name: /Codex CLI/ }));
    expect(screen.queryByLabelText("AI CLI 官方认证")).not.toBeInTheDocument();
    expect(screen.getByLabelText("所选 AI CLI 模型 ID")).toHaveTextContent("gateway/model-a");
    fireEvent.change(screen.getByLabelText("所选 AI CLI 模型 ID"), { target: { value: "gateway/model-b" } });
    expect(JSON.parse(localStorage.getItem("embedkit.ai-cli.preferences.v4") || "{}")).toMatchObject({ models: { codex: "gateway/model-b" } });
    fireEvent.click(screen.getByRole("radio", { name: /OpenCode CLI/ }));
    expect(screen.getByLabelText("所选 AI CLI API Key")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "调用官方指令" }));
    expect(await screen.findByLabelText("OpenCode 官方模型原始输出")).toHaveTextContent("ebest-qwen/qwen3.6-35b-a3b");
    expect(discoverAiCliModels).toHaveBeenCalledWith("opencode");
    fireEvent.click(screen.getByRole("button", { name: "刷新官方认证状态" }));
    expect(await screen.findByLabelText("AI CLI 官方认证原始输出")).toHaveTextContent("OPENAI_API_KEY");
    expect(inspectAiCliAuth).toHaveBeenCalledWith("opencode");
    fireEvent.click(screen.getByRole("button", { name: "打开官方登录" }));
    await waitFor(() => expect(launchAiCliAuth).toHaveBeenCalledWith("opencode"));
    fireEvent.change(screen.getByLabelText("所选 AI CLI 凭据供应商"), {
      target: { value: "zhipuai" },
    });
    const modelSelector = screen.getByLabelText("所选 OpenCode 供应商模型");
    expect(within(modelSelector).getAllByRole("option")).toHaveLength(3);
    expect(within(modelSelector).queryByText("openai/gpt-5.4")).not.toBeInTheDocument();
    fireEvent.change(modelSelector, { target: { value: "zhipuai/glm-4.5-air" } });
    expect(modelSelector).toHaveValue("zhipuai/glm-4.5-air");
    expect(JSON.parse(localStorage.getItem("embedkit.ai-cli.preferences.v4") || "{}")).toMatchObject({ models: { opencode: "zhipuai/glm-4.5-air" } });
  });

  it("shows only AI CLIs that Local Agent actually detects", async () => {
    vi.mocked(listAiCliTools).mockResolvedValue({
      schemaVersion: 1,
      tools: [
        { id: "codex", name: "Codex CLI", available: true, officialAuth: true, version: "0.173.0" },
        { id: "claude", name: "Claude Code CLI", available: false, version: "" },
        { id: "opencode", name: "OpenCode CLI", available: false, version: "" },
      ],
    });
    render(<AiPage />);
    fireEvent.click(screen.getByTitle("AI 设置"));

    expect(await screen.findByRole("radio", { name: /Codex CLI/ })).toBeVisible();
    expect(screen.queryByRole("radio", { name: /Claude Code CLI/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /OpenCode CLI/ })).not.toBeInTheDocument();
  });

  it("owns CLI credential configuration in AI Assistant settings", async () => {
    vi.mocked(listAiCliTools).mockResolvedValue({
      schemaVersion: 1,
      tools: [
        {
          id: "codex",
          name: "Codex CLI",
          available: true,
          version: "1.19.0",
          officialAuth: true,
          credential: {
            state: "unknown",
            method: "unknown",
            source: "未发现凭据",
            configurable: true,
            providers: [
              {
                id: "openai",
                name: "OpenAI",
                environmentVariable: "OPENAI_API_KEY",
                state: "missing",
                source: "未发现环境变量",
              },
            ],
          },
        },
      ],
    });
    vi.mocked(configureAiCliCredential).mockResolvedValue({
      schemaVersion: 1,
      toolId: "codex",
      providerId: "openai",
      credential: {
        state: "configured",
        method: "api-key",
        source: "临时凭据",
        configurable: true,
      },
    });
    render(<AiPage />);
    fireEvent.click(screen.getByTitle("AI 设置"));
    expect(await screen.findByLabelText("AI CLI 官方认证")).toHaveTextContent("Codex CLI 官方认证流程");
    fireEvent.change(await screen.findByLabelText("所选 AI CLI API Key"), {
      target: { value: "secret-value" },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await waitFor(() =>
      expect(configureAiCliCredential).toHaveBeenCalledWith(
        "codex",
        "openai",
        "secret-value",
      ),
    );
    expect(screen.queryByDisplayValue("secret-value")).not.toBeInTheDocument();
  });

  it("distinguishes a running Ollama service from an installed model", async () => {
    vi.mocked(loadStoredAiConfig).mockReturnValue({
      schemaVersion: 2,
      provider: "local",
      model: "qwen2.5:7b",
      apiKey: "",
      customEndpoint:
        "http://127.0.0.1:9999/proxy/http://localhost:11434/v1/chat/completions",
    });
    render(<AiPage />);

    expect(await screen.findByText("Ollama 无可用模型")).toBeVisible();
    expect(
      screen.getByText(/Ollama 服务已启动，但本机没有可用模型/),
    ).toBeVisible();
    fireEvent.change(
      screen.getByPlaceholderText("问我关于嵌入式开发的问题..."),
      { target: { value: "分析这段代码" } },
    );
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
    expect(streamAiResponse).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTitle("AI 设置"));
    expect(await screen.findByText(/服务已启动，但尚未安装模型/)).toBeVisible();
    expect(screen.getByText("ollama pull qwen2.5:7b")).toBeVisible();
    await waitFor(() => expect(screen.getByLabelText("模型")).toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "切换免费云端" }));
    expect(screen.getByLabelText("模型")).toHaveValue("openrouter/free");
  });

  it("automatically retries discovery while the Local Agent is starting", async () => {
    vi.mocked(loadStoredAiConfig).mockReturnValue({
      schemaVersion: 2,
      provider: "local",
      model: "qwen2.5:7b",
      apiKey: "",
      customEndpoint:
        "http://127.0.0.1:9999/proxy/http://localhost:11434/v1/chat/completions",
    });
    vi.mocked(detectLocalServers)
      .mockResolvedValueOnce(Array())
      .mockResolvedValueOnce([
        {
          name: "Ollama",
          url: "http://localhost:11434",
          chatUrl: "http://localhost:11434/v1/chat/completions",
          models: [{ id: "qwen2.5:7b", name: "qwen2.5:7b" }],
        },
      ]);

    render(<AiPage />);

    expect(await screen.findByText(/Ollama: qwen2.5:7b/)).toBeVisible();
    expect(detectLocalServers).toHaveBeenCalledTimes(2);
  });

  it("selects among multiple local services and restores each model and key", async () => {
    const alpha = {
      name: "Alpha Local",
      kind: "openai-compatible",
      url: "http://localhost:8001",
      chatUrl: "http://localhost:8001/v1/chat/completions",
      requiresKey: true,
      models: [
        { id: "alpha-small", name: "Alpha Small" },
        { id: "alpha-large", name: "Alpha Large" },
      ],
    };
    const beta = {
      name: "Beta Local",
      kind: "openai-compatible",
      url: "http://localhost:8002",
      chatUrl: "http://localhost:8002/v1/chat/completions",
      requiresKey: true,
      models: [{ id: "beta-main", name: "Beta Main" }],
    };
    vi.mocked(loadStoredAiConfig).mockReturnValue({
      schemaVersion: 3,
      provider: "local",
      model: "alpha-small",
      apiKey: "",
      customEndpoint:
        "http://127.0.0.1:9999/proxy/http://localhost:8001/v1/chat/completions",
      customApiKey: "",
      localProfiles: {},
    });
    vi.mocked(detectLocalServers).mockResolvedValue([alpha, beta]);
    render(<AiPage />);
    fireEvent.click(screen.getByTitle("AI 设置"));

    const modelSelect = await waitFor(
      () => document.querySelector("#ai-model-select") as HTMLSelectElement,
    );
    await waitFor(() => expect(modelSelect).toHaveValue("alpha-small"));
    fireEvent.change(modelSelect, { target: { value: "alpha-large" } });
    fireEvent.change(screen.getByPlaceholderText("Alpha Local API Key"), {
      target: { value: "alpha-secret" },
    });
    const alphaConfig = screen.getByLabelText("Alpha Local 当前配置");
    expect(within(alphaConfig).getByText("alpha-large")).toBeVisible();
    expect(within(alphaConfig).getByText("••••cret")).toBeVisible();
    expect(screen.queryByText("alpha-secret")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Beta Local/ }));
    expect(modelSelect).toHaveValue("beta-main");
    expect(
      screen.queryByLabelText("Alpha Local 当前配置"),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("Beta Local 当前配置")).toHaveTextContent(
      "API Key未配置",
    );
    fireEvent.change(screen.getByPlaceholderText("Beta Local API Key"), {
      target: { value: "beta-secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Alpha Local/ }));

    expect(modelSelect).toHaveValue("alpha-large");
    expect(screen.getByPlaceholderText("Alpha Local API Key")).toHaveValue(
      "alpha-secret",
    );
    await waitFor(() =>
      expect(
        vi.mocked(persistAiConfig).mock.calls.at(-1)?.[0].localProfiles,
      ).toMatchObject({
        [alpha.chatUrl]: { model: "alpha-large", apiKey: "alpha-secret" },
        [beta.chatUrl]: { model: "beta-main", apiKey: "beta-secret" },
      }),
    );
  });

  it("clears only the selected local service configuration", async () => {
    const alpha = {
      name: "Alpha Local",
      url: "http://localhost:8001",
      chatUrl: "http://localhost:8001/v1/chat/completions",
      requiresKey: true,
      models: [
        { id: "alpha-small", name: "Alpha Small" },
        { id: "alpha-large", name: "Alpha Large" },
      ],
    };
    const betaEndpoint = "http://localhost:8002/v1/chat/completions";
    vi.mocked(loadStoredAiConfig).mockReturnValue({
      schemaVersion: 3,
      provider: "local",
      model: "alpha-large",
      apiKey: "",
      customEndpoint: `http://127.0.0.1:9999/proxy/${alpha.chatUrl}`,
      customApiKey: "alpha-secret",
      localProfiles: {
        [alpha.chatUrl]: { model: "alpha-large", apiKey: "alpha-secret" },
        [betaEndpoint]: { model: "beta-main", apiKey: "beta-secret" },
      },
    });
    vi.mocked(detectLocalServers).mockResolvedValue([alpha]);
    render(<AiPage />);
    fireEvent.click(screen.getByTitle("AI 设置"));

    await screen.findByLabelText("Alpha Local 当前配置");
    fireEvent.click(screen.getByRole("button", { name: "清除当前服务 Key" }));
    expect(screen.getByPlaceholderText("Alpha Local API Key")).toHaveValue("");
    expect(screen.getByLabelText("Alpha Local 当前配置")).toHaveTextContent(
      "API Key未配置",
    );

    vi.mocked(confirm).mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "重置当前服务配置" }));
    expect(document.querySelector("#ai-model-select")).toHaveValue(
      "alpha-large",
    );
    vi.mocked(confirm).mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole("button", { name: "重置当前服务配置" }));
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining("其他服务及工程证据不会改变"),
    );
    expect(document.querySelector("#ai-model-select")).toHaveValue(
      "alpha-small",
    );
    await waitFor(() => {
      const saved = vi.mocked(persistAiConfig).mock.calls.at(-1)?.[0];
      expect(saved?.localProfiles?.[alpha.chatUrl]).toBeUndefined();
      expect(saved?.localProfiles?.[betaEndpoint]).toMatchObject({
        model: "beta-main",
        apiKey: "beta-secret",
      });
    });
  });

  it("uploads an image-only prompt without persisting image bytes", async () => {
    vi.mocked(loadStoredAiConfig).mockReturnValue({
      schemaVersion: 2,
      provider: "openrouter",
      model: "openrouter/free",
      apiKey: "sk-or-test-1234567890",
    });
    vi.mocked(streamAiResponse).mockImplementation(
      async (_config, _messages, _onChunk, onDone) => onDone(),
    );
    const png = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      "board.png",
      { type: "image/png" },
    );
    render(<AiPage />);

    fireEvent.change(screen.getByLabelText("选择图片"), {
      target: { files: [png] },
    });
    expect(await screen.findByAltText("board.png")).toBeVisible();
    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() => expect(streamAiResponse).toHaveBeenCalledTimes(1));
    const requestMessages = vi.mocked(streamAiResponse).mock.calls[0][1];
    expect(requestMessages.at(-1)).toMatchObject({
      role: "user",
      images: [{ mimeType: "image/png" }],
    });
    expect(localStorage.getItem("embedkit-ai-config") || "").not.toContain(
      "data:image/png",
    );
    expect(sessionStorage.getItem("embedkit-ai-secrets") || "").not.toContain(
      "data:image/png",
    );
  });

  it("accepts images pasted into or dropped onto the message input", async () => {
    vi.mocked(loadStoredAiConfig).mockReturnValue({
      schemaVersion: 2,
      provider: "openrouter",
      model: "openrouter/free",
      apiKey: "sk-or-test-1234567890",
    });
    const pastedPng = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      "clipboard.png",
      { type: "image/png" },
    );
    const droppedJpeg = new File(
      [new Uint8Array([0xff, 0xd8, 0xff, 0xe0])],
      "board.jpg",
      { type: "image/jpeg" },
    );
    render(<AiPage />);

    const input = screen.getByRole("textbox", { name: "AI 消息输入" });
    fireEvent.paste(input, { clipboardData: { files: [pastedPng] } });
    expect(await screen.findByAltText("clipboard.png")).toBeVisible();

    const dropZone = input.parentElement as HTMLDivElement;
    fireEvent.drop(dropZone, {
      dataTransfer: { files: [droppedJpeg], types: ["Files"] },
    });
    expect(await screen.findByAltText("board.jpg")).toBeVisible();
    expect(screen.getByLabelText("待发送图片").children).toHaveLength(2);
  });

  it("restores selected images when the model rejects visual input", async () => {
    vi.mocked(loadStoredAiConfig).mockReturnValue({
      schemaVersion: 2,
      provider: "openrouter",
      model: "openrouter/free",
      apiKey: "sk-or-test-1234567890",
    });
    vi.mocked(streamAiResponse).mockImplementation(
      async (_config, _messages, _onChunk, _onDone, onError) =>
        onError("当前模型不支持图片"),
    );
    const png = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      "retry.png",
      { type: "image/png" },
    );
    render(<AiPage />);

    fireEvent.change(screen.getByLabelText("选择图片"), {
      target: { files: [png] },
    });
    expect(await screen.findByAltText("retry.png")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    expect(await screen.findByText("当前模型不支持图片")).toBeVisible();
    expect(screen.getByLabelText("待发送图片")).toBeVisible();
    expect(screen.getByAltText("retry.png")).toBeVisible();
  });

  it("restores the current-session recap after refresh and prefills it for continuation", async () => {
    vi.mocked(loadStoredAiConfig).mockReturnValue({
      schemaVersion: 2,
      provider: "openrouter",
      model: "openrouter/free",
      apiKey: "sk-or-test-1234567890",
    });
    vi.mocked(streamAiResponse).mockImplementation(
      async (_config, _messages, onChunk, onDone) => {
        onChunk("建议先检查时钟和中断配置。");
        onDone();
      },
    );
    const first = render(<AiPage />);
    fireEvent.change(
      screen.getByPlaceholderText("问我关于嵌入式开发的问题..."),
      { target: { value: "UART 为什么没有输出？" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    expect(await screen.findByText("建议先检查时钟和中断配置。")).toBeVisible();
    fireEvent(window, new Event("beforeunload"));
    first.unmount();

    render(<AiPage />);
    expect(
      await screen.findByRole("complementary", { name: "上轮会话摘要" }),
    ).toHaveTextContent("UART 为什么没有输出");
    fireEvent.click(screen.getByRole("button", { name: "带摘要继续" }));
    expect(
      (
        screen.getByPlaceholderText(
          "问我关于嵌入式开发的问题...",
        ) as HTMLInputElement
      ).value,
    ).toContain("建议先检查时钟和中断配置");
  });

  it("classifies assistant analysis separately from its conclusion", async () => {
    vi.mocked(loadStoredAiConfig).mockReturnValue({
      schemaVersion: 2,
      provider: "openrouter",
      model: "openrouter/free",
      apiKey: "sk-or-test-1234567890",
    });
    vi.mocked(streamAiResponse).mockImplementation(
      async (_config, _messages, onChunk, onDone) => {
        onChunk(
          "## 分析\n日志显示 UART 超时。\n\n## 风险\n尚未采集示波器波形。\n\n## 结论\n先核验外设时钟。",
        );
        onDone();
      },
    );
    render(<AiPage />);

    fireEvent.change(
      screen.getByPlaceholderText("问我关于嵌入式开发的问题..."),
      { target: { value: "分析 UART 超时" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    expect(await screen.findByRole("heading", { name: "风险" })).toBeVisible();
    expect(screen.getAllByText("分析", { selector: "span" })).toHaveLength(2);
    expect(screen.getByText("结论", { selector: "span" })).toBeVisible();
  });

  it("returns to the engineering workspace after closing routed CLI settings", async () => {
    window.location.hash =
      "#/ai?settings=cli&returnTo=%2Fengineering%3FprojectId%3Dproject-1";
    render(<AiPage />);

    fireEvent.click(await screen.findByRole("button", { name: "关闭 AI 设置" }));

    expect(window.location.hash).toBe("#/engineering?projectId=project-1");
  });

  it("returns to the engineering workspace when clicking the settings backdrop", async () => {
    window.location.hash =
      "#/ai?settings=cli&returnTo=%2Fengineering%3FprojectId%3Dproject-1";
    render(<AiPage />);

    const dialog = await screen.findByRole("heading", { name: "AI 设置" });
    fireEvent.click(dialog.parentElement?.parentElement?.parentElement as HTMLElement);

    expect(window.location.hash).toBe("#/engineering?projectId=project-1");
  });
});
