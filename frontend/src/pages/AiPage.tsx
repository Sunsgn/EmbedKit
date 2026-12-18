import {
  useState,
  useRef,
  useEffect,
  useCallback,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
} from "react";
import {
  Sparkles,
  Send,
  Code2,
  Lightbulb,
  Bug,
  GitPullRequest,
  RefreshCw,
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
  Cpu,
  Terminal,
  Zap,
  Settings,
  X,
  Key,
  Loader2,
  ImagePlus,
} from "lucide-react";
import CodeEditor from "../components/CodeEditor";
import StructuredMarkdown from "../components/StructuredMarkdown";
import { chips } from "../data/chips";
import { AI_PROVIDERS, type ProviderKey, type AiConfig } from "../types/ai";
import {
  clearStoredAiApiKeys,
  clearStoredAiConfig,
  detectLocalServers,
  loadStoredAiConfig,
  localProxyUrl,
  persistAiConfig,
  streamAiResponse,
  type LocalServer,
} from "../services/aiService";
import {
  configureAiCliCredential,
  discoverAiCliModels,
  inspectAiCliAuth,
  launchAiCliAuth,
  listAiCliTools,
  type AiCliAccessMode,
  type AiCliModelDiscovery,
  type AiCliAuthStatus,
  type AiCliTool,
} from "../services/aiCli";
import {
  AI_CLI_IDLE_TIMEOUT_MINUTES,
  clearAiCliPreferences,
  loadAiCliAccessMode,
  loadAiCliIdleTimeoutMinutes,
  loadAiCliModel,
  loadAiCliToolId,
  saveAiCliAccessMode,
  saveAiCliIdleTimeoutMinutes,
  saveAiCliModel,
  saveAiCliToolId,
} from "../services/aiCliPreferences";
import {
  buildChatSessionSummary,
  createChatSessionSummaryId,
  deleteChatSessionSummary,
  latestChatSessionSummary,
  saveChatSessionSummary,
  type ChatSummaryMessage,
  type ChatSummaryReason,
} from "../services/chatSessionSummaries";
import {
  AI_IMAGE_ACCEPT,
  AI_IMAGE_MAX_COUNT,
  AI_IMAGE_MAX_TOTAL_BYTES,
  getAiImageFilesFromClipboard,
  readAiImageAttachment,
  type AiImageAttachment,
} from "../services/aiImageInput";
import { clearAiTokenUsage, estimateAiTokens, listAiTokenUsage, recordAiTokenUsage } from "../services/aiTokenUsage";

interface Message {
  role: "user" | "assistant";
  content: string;
  code?: string;
  images?: Array<AiImageAttachment>;
  timestamp: Date;
}

const quickPrompts = [
  {
    icon: Bug,
    label: "调试 UART 不工作",
    prompt: "我的 STM32 UART 没有发送数据。帮我调试一下。",
  },
  {
    icon: Code2,
    label: "生成 SPI 驱动",
    prompt: "为 STM32F103 生成一个使用 HAL 库的 SPI 驱动。",
  },
  {
    icon: Lightbulb,
    label: "FreeRTOS 任务模板",
    prompt: "创建一个带有队列和信号量的 FreeRTOS 任务模板。",
  },
  {
    icon: GitPullRequest,
    label: "重构 I2C 代码",
    prompt: "帮我重构 I2C 驱动，使其更加模块化。",
  },
];

// 新用户默认使用网页可访问的云端 API；本地 Ollama/LM Studio 继续作为隐私优先的可选方式。
const DEFAULT_PROVIDER: ProviderKey = "openrouter";
const DEFAULT_MODEL = AI_PROVIDERS.openrouter.defaultModel;
const DEFAULT_LOCAL_ENDPOINT = localProxyUrl(
  "http://localhost:11434/v1/chat/completions",
);
const LOCAL_DISCOVERY_MAX_ATTEMPTS = 3;
const LOCAL_DISCOVERY_INITIAL_DELAY_MS = 400;
const LOCAL_DISCOVERY_MAX_DELAY_MS = 2_000;
const PROVIDER_ORDER: ProviderKey[] = [
  "openrouter",
  "gemini",
  "custom",
  "local",
  "huggingface",
];
const defaultAiConfig = (): AiConfig => ({
  schemaVersion: 3,
  provider: DEFAULT_PROVIDER,
  model: DEFAULT_MODEL,
  apiKey: "",
  localProfiles: {},
  persistSecrets: false,
});
const NO_LOCAL_MODELS_MESSAGE =
  "Ollama 服务已启动，但本机没有可用模型。请先运行 ollama pull qwen2.5:7b，完成后在 AI 设置中点击“刷新”。";
const maskedApiKey = (value: string) =>
  value ? `••••${value.slice(-4)}` : "未配置";
const localProfile = (model: string, apiKey: string) => ({
  model,
  apiKey,
  updatedAt: new Date().toISOString(),
});

const waitForLocalDiscoveryRetry = (delayMs: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const handleAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", handleAbort);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", handleAbort, { once: true });
  });

async function detectLocalServersWithRetry(
  signal: AbortSignal,
): Promise<Array<LocalServer>> {
  for (
    let attempt = 0;
    attempt < LOCAL_DISCOVERY_MAX_ATTEMPTS && !signal.aborted;
    attempt += 1
  ) {
    const servers = await detectLocalServers();
    if (
      servers.length > 0 ||
      attempt === LOCAL_DISCOVERY_MAX_ATTEMPTS - 1 ||
      signal.aborted
    )
      return servers;
    const delayMs = Math.min(
      LOCAL_DISCOVERY_INITIAL_DELAY_MS * 2 ** attempt,
      LOCAL_DISCOVERY_MAX_DELAY_MS,
    );
    await waitForLocalDiscoveryRetry(delayMs, signal);
  }
  return Array<LocalServer>();
}

function extractCode(content: string): string | undefined {
  const match = content.match(/```(\w+)?\n([\s\S]*?)```/);
  if (match) {
    return match[2].trim();
  }
  return undefined;
}

function extractText(content: string): string {
  const codeMatch = content.match(/```[\s\S]*?```/);
  if (codeMatch) {
    return content.replace(codeMatch[0], "").trim();
  }
  return content;
}

export default function AiPage() {
  const settingsParams = new URLSearchParams(
    window.location.hash.split("?")[1] ?? "",
  );
  const requestedReturnTo = settingsParams.get("returnTo") ?? "";
  const returnTo = /^\/engineering(?:\?|$)/.test(requestedReturnTo)
    ? requestedReturnTo
    : "";
  const [messages, setMessages] = useState<Message[]>([
    {
      role: "assistant",
      content:
        "你好！我是嵌入式开发 AI 助手。我可以结合目标芯片帮你理解代码、分析日志和排查通信问题。\n\n默认使用云端网页 API，也可以在设置中切换到本地 Ollama 或 LM Studio。",
      timestamp: new Date(),
    },
  ]);
  const [input, setInput] = useState("");
  useEffect(() => {
    const saved = latestChatSessionSummary("assistant")?.messages;
    if (saved?.length) setMessages(saved.map((message) => ({ ...message, timestamp: new Date() })));
  }, []);
  const [selectedImages, setSelectedImages] =
    useState<Array<AiImageAttachment>>(Array());
  const [isReadingImages, setIsReadingImages] = useState(false);
  const [isDraggingImages, setIsDraggingImages] = useState(false);
  const [isTyping, setIsTyping] = useState(false);
  const [selectedChip, setSelectedChip] = useState(chips[0]);
  const [showCode, setShowCode] = useState<number | null>(null);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [showSettings, setShowSettings] = useState(
    () =>
      new URLSearchParams(window.location.hash.split("?")[1] ?? "").get(
        "settings",
      ) === "cli",
  );
  const closeSettings = (navigateBack = true) => {
    setShowSettings(false);
    if (navigateBack && returnTo) {
      window.location.hash = `#${returnTo}`;
      return;
    }
    // 清理通过 ?settings=cli 打开的地址，但不触发 hashchange；这样关闭设置
    // 只收起弹窗，当前对话消息、输入内容和上下文状态继续保留。
    if (window.location.hash.includes("?settings="))
      window.history.replaceState(null, "", "#/ai");
  };
  const [error, setError] = useState<string | null>(null);
  const [detectedServers, setDetectedServers] = useState<LocalServer[]>([]);
  const [serverLoading, setServerLoading] = useState(true);
  const [cliTools, setCliTools] = useState<Array<AiCliTool>>(Array());
  const [cliToolsLoading, setCliToolsLoading] = useState(false);
  const [cliToolsError, setCliToolsError] = useState("");
  const [cliModelsLoading, setCliModelsLoading] = useState(false);
  const [cliModelDiscovery, setCliModelDiscovery] = useState<AiCliModelDiscovery | null>(null);
  const [cliAuthStatus, setCliAuthStatus] = useState<AiCliAuthStatus | null>(null);
  const [cliAuthLoading, setCliAuthLoading] = useState(false);
  const [selectedCliToolId, setSelectedCliToolId] = useState(() =>
    loadAiCliToolId(),
  );
  const [selectedCliModel, setSelectedCliModel] = useState(() =>
    loadAiCliModel(loadAiCliToolId()),
  );
  const [cliCredentialProviderId, setCliCredentialProviderId] = useState("");
  const [cliCredentialInput, setCliCredentialInput] = useState("");
  const [cliCredentialSaving, setCliCredentialSaving] = useState(false);
  const [cliAccessMode, setCliAccessMode] = useState<AiCliAccessMode>(() =>
    loadAiCliAccessMode(),
  );
  const [cliIdleTimeoutMinutes, setCliIdleTimeoutMinutes] = useState(() =>
    loadAiCliIdleTimeoutMinutes(),
  );
  const [configNotice, setConfigNotice] = useState("");
  const [tokenUsage, setTokenUsage] = useState(() => listAiTokenUsage());
  const [previousSummary, setPreviousSummary] = useState(() =>
    latestChatSessionSummary("assistant"),
  );
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  // AI Config (persisted to localStorage)
  const [config, setConfig] = useState<AiConfig>(() => {
    try {
      const parsed = loadStoredAiConfig();
      if (parsed) {
        const legacyDefault =
          parsed.schemaVersion === undefined &&
          ((parsed.provider === "huggingface" && !parsed.apiKey) ||
            (parsed.provider === "local" &&
              parsed.model === "qwen2.5:7b" &&
              parsed.customEndpoint === DEFAULT_LOCAL_ENDPOINT));
        if (legacyDefault) return defaultAiConfig();
        return { ...parsed, schemaVersion: 3 };
      }
    } catch {
      /* ignore */
    }
    return defaultAiConfig();
  });
  const summaryMessagesRef = useRef<ChatSummaryMessage[]>([]);
  const summaryIdRef = useRef(createChatSessionSummaryId("assistant"));
  const summaryStartedAtRef = useRef(new Date().toISOString());
  const configRef = useRef(config);
  const unloadingRef = useRef(false);

  const finalizeSummary = useCallback(
    (reason: ChatSummaryReason, showAsPrevious = false) => {
      const activeConfig = configRef.current;
      const summary = buildChatSessionSummary({
        id: summaryIdRef.current,
        scopeId: "assistant",
        title: "AI 助手",
        toolName: `${AI_PROVIDERS[activeConfig.provider].name} / ${activeConfig.model}`,
        startedAt: summaryStartedAtRef.current,
        messages: summaryMessagesRef.current,
        reason,
      });
      if (!summary) return null;
      saveChatSessionSummary(summary);
      if (showAsPrevious) setPreviousSummary(summary);
      return summary;
    },
    [],
  );

  const startSummarySession = useCallback(() => {
    summaryMessagesRef.current = [];
    summaryIdRef.current = createChatSessionSummaryId("assistant");
    summaryStartedAtRef.current = new Date().toISOString();
  }, []);

  const applyDetectedServers = useCallback((servers: LocalServer[]) => {
    setDetectedServers(servers);
    setServerLoading(false);
    const available = servers.flatMap((server) =>
      server.models.map((model) => ({ server, model })),
    );
    if (!available.length) {
      setError((current) =>
        servers.length
          ? NO_LOCAL_MODELS_MESSAGE
          : current === NO_LOCAL_MODELS_MESSAGE
            ? null
            : current,
      );
      return;
    }
    setError((current) =>
      current === NO_LOCAL_MODELS_MESSAGE ? null : current,
    );
    setConfig((previous) => {
      const selectedServer = servers.find((server) =>
        previous.customEndpoint?.includes(server.chatUrl),
      );
      const storedProfile = selectedServer
        ? (previous.localProfiles?.[selectedServer.chatUrl] ??
          previous.localProfiles?.[previous.customEndpoint ?? ""])
        : undefined;
      const selectedModel = selectedServer?.models.find(
        (model) =>
          model.id === storedProfile?.model || model.id === previous.model,
      );
      const selected =
        selectedServer && selectedModel
          ? { server: selectedServer, model: selectedModel }
          : available[0];
      const endpoint = localProxyUrl(selected.server.chatUrl);
      const apiKey = storedProfile?.apiKey ?? previous.customApiKey ?? "";
      const needsProfileCanonicalization = Boolean(
        storedProfile && !previous.localProfiles?.[selected.server.chatUrl],
      );
      const localProfiles = storedProfile
        ? {
            ...previous.localProfiles,
            [selected.server.chatUrl]: localProfile(
              storedProfile.model,
              storedProfile.apiKey,
            ),
          }
        : previous.localProfiles;
      if (
        storedProfile &&
        previous.customEndpoint &&
        previous.customEndpoint !== selected.server.chatUrl
      )
        delete localProfiles?.[previous.customEndpoint];
      return previous.model === selected.model.id &&
        previous.customEndpoint === endpoint &&
        previous.customApiKey === apiKey &&
        !needsProfileCanonicalization
        ? previous
        : {
            ...previous,
            model: selected.model.id,
            customEndpoint: endpoint,
            customApiKey: apiKey,
            localProfiles,
          };
    });
  }, []);

  useEffect(() => {
    configRef.current = config;
    persistAiConfig(config);
  }, [config]);

  useEffect(() => {
    const handleBeforeUnload = () => {
      unloadingRef.current = true;
      finalizeSummary("refresh");
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      finalizeSummary(unloadingRef.current ? "refresh" : "disconnect");
    };
  }, [finalizeSummary]);

  // Detect local servers when local provider is selected
  useEffect(() => {
    if (config.provider !== "local") return;
    const controller = new AbortController();
    detectLocalServersWithRetry(controller.signal)
      .then((servers) => {
        if (!controller.signal.aborted) applyDetectedServers(servers);
      })
      .catch(() => {
        if (!controller.signal.aborted) setServerLoading(false);
      });
    return () => controller.abort();
  }, [applyDetectedServers, config.provider]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const providerInfo = AI_PROVIDERS[config.provider];
  const selectedLocalServer =
    config.provider === "local"
      ? detectedServers.find((server) =>
          config.customEndpoint?.includes(server.chatUrl),
        )
      : undefined;
  const detectedLocalModels = selectedLocalServer?.models ?? Array();
  const localServerNeedsKey = Boolean(
    selectedLocalServer?.requiresKey ||
    selectedLocalServer?.kind === "opencode",
  );
  const localServiceWithoutModels =
    config.provider === "local" &&
    !serverLoading &&
    detectedServers.length > 0 &&
    detectedLocalModels.length === 0;
  const detectedLocalModelSelected = detectedLocalModels.some(
    (model) => model.id === config.model,
  );
  const hasManualLocalConfig = Boolean(
    config.customEndpoint &&
    config.customEndpoint !== DEFAULT_LOCAL_ENDPOINT &&
    config.model.trim(),
  );
  const isConfigured =
    config.provider === "local"
      ? !serverLoading &&
        !localServiceWithoutModels &&
        (detectedLocalModelSelected || hasManualLocalConfig) &&
        (!localServerNeedsKey || Boolean(config.customApiKey))
      : config.provider === "custom"
        ? (config.customEndpoint?.length || 0) > 5
        : providerInfo.requiresKey
          ? config.apiKey.length > 10
          : true;

  const addImageFiles = async (files: Array<File>) => {
    if (isReadingImages || files.length === 0) return;
    const availableSlots = AI_IMAGE_MAX_COUNT - selectedImages.length;
    if (availableSlots <= 0) {
      setError(`每次最多上传 ${AI_IMAGE_MAX_COUNT} 张图片`);
      return;
    }
    setIsReadingImages(true);
    try {
      const accepted: Array<AiImageAttachment> = Array();
      const failures: Array<string> = Array();
      let totalBytes = selectedImages.reduce(
        (sum, image) => sum + image.size,
        0,
      );
      for (const file of files.slice(0, availableSlots)) {
        try {
          const image = await readAiImageAttachment(file);
          if (totalBytes + image.size > AI_IMAGE_MAX_TOTAL_BYTES) {
            failures.push(`${file.name} 会使图片合计超过 12 MiB 上限`);
            continue;
          }
          totalBytes += image.size;
          accepted.push(image);
        } catch (selectionError) {
          failures.push(
            selectionError instanceof Error
              ? selectionError.message
              : `${file.name} 读取失败`,
          );
        }
      }
      if (files.length > availableSlots)
        failures.push(`每次最多上传 ${AI_IMAGE_MAX_COUNT} 张图片`);
      if (accepted.length)
        setSelectedImages((current) => [...current, ...accepted]);
      setError(failures.length ? failures.join("；") : null);
    } finally {
      setIsReadingImages(false);
    }
  };

  const handleImageSelection = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || Array<File>());
    event.target.value = "";
    void addImageFiles(files);
  };

  const handleImagePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const files = getAiImageFilesFromClipboard(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    void addImageFiles(files);
  };

  const handleImageDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingImages(false);
    void addImageFiles(Array.from(event.dataTransfer.files));
  };

  const handleSend = async () => {
    if (
      (!input.trim() && selectedImages.length === 0) ||
      isTyping ||
      isReadingImages
    )
      return;
    if (!isConfigured) {
      setError(
        config.provider === "local"
          ? "请先选择已安装的本地模型，或填写可用的本地兼容端点。"
          : "请先在 AI 设置中填写云端服务 API Key。",
      );
      setShowSettings(true);
      return;
    }
    if (localServiceWithoutModels) {
      setError(NO_LOCAL_MODELS_MESSAGE);
      setShowSettings(true);
      return;
    }

    const userInput =
      input.trim() || "请识别并分析图片中的内容，指出可核验的细节与不确定项。";
    const requestImages = selectedImages.map((image) => ({
      mimeType: image.mimeType,
      dataUrl: image.dataUrl,
    }));
    const userMsg: Message = {
      role: "user",
      content: userInput,
      images: selectedImages,
      timestamp: new Date(),
    };
    summaryMessagesRef.current = [
      ...summaryMessagesRef.current,
      {
        role: "user",
        content: `${userInput}${selectedImages.length ? `（附 ${selectedImages.length} 张图片，未持久化）` : ""}`,
      },
    ];
    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setSelectedImages(Array());
    setIsTyping(true);
    setError(null);

    // Build conversation history
    const history = messages
      .filter((m) => m.content)
      .map((m) => ({ role: m.role, content: m.content }));

    // Add chip context to user input
    const enhancedInput = `[目标芯片: ${selectedChip.name} (${selectedChip.series})]\n${userInput}`;

    // Create placeholder for assistant response
    const assistantIndex = messages.length + 1;
    setMessages((prev) => [
      ...prev,
      { role: "assistant", content: "", timestamp: new Date() },
    ]);

    let fullContent = "";

    try {
      await streamAiResponse(
        config,
        [
          ...history.map((m) => ({ role: m.role, content: m.content })),
          { role: "user", content: enhancedInput, images: requestImages },
        ],
        (chunk) => {
          fullContent += chunk;
          const summaryMessages = summaryMessagesRef.current;
          summaryMessagesRef.current = summaryMessages.length > 0 && summaryMessages[summaryMessages.length - 1].role === "assistant"
            ? summaryMessages.map((message, index) => index === summaryMessages.length - 1 ? { ...message, content: fullContent } : message)
            : [...summaryMessages, { role: "assistant", content: fullContent }];
          const code = extractCode(fullContent);
          const text = extractText(fullContent);
          setMessages((prev) => {
            const updated = [...prev];
            updated[assistantIndex] = {
              ...updated[assistantIndex],
              content: text,
              code: code,
            };
            return updated;
          });
        },
        () => {
          if (fullContent.trim())
            summaryMessagesRef.current = [
              ...summaryMessagesRef.current,
              { role: "assistant", content: fullContent },
            ];
          finalizeSummary("active");
          setIsTyping(false);
          recordAiTokenUsage({ provider: config.provider, model: config.model, inputTokens: estimateAiTokens(JSON.stringify(history) + enhancedInput), outputTokens: estimateAiTokens(fullContent), estimated: true });
          setTokenUsage(listAiTokenUsage());
        },
        (err) => {
          finalizeSummary("disconnect");
          setError(err);
          if (userMsg.images?.length) {
            setMessages((prev) => prev.slice(0, -2));
            setSelectedImages(userMsg.images || Array<AiImageAttachment>());
            setInput(userInput);
          } else {
            setMessages((prev) => prev.slice(0, -1));
          }
          setIsTyping(false);
        },
      );
    } catch {
      finalizeSummary("disconnect");
      setError("请求失败，请检查网络连接");
      if (userMsg.images?.length) {
        setMessages((prev) => prev.slice(0, -2));
        setSelectedImages(userMsg.images || Array<AiImageAttachment>());
        setInput(userInput);
      } else {
        setMessages((prev) => prev.slice(0, -1));
      }
      setIsTyping(false);
    }
  };

  const handleQuickPrompt = (prompt: string) => {
    setInput(prompt);
  };

  const handleCopyCode = (index: number) => {
    const msg = messages[index];
    if (msg.code) {
      navigator.clipboard.writeText(msg.code);
      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex(null), 2000);
    }
  };

  const handleClearConfig = () => {
    if (
      !window.confirm(
        "删除全部 AI 服务配置？工程、分析报告和会话证据不会删除。",
      )
    )
      return;
    setConfig(defaultAiConfig());
    clearStoredAiConfig();
    setConfigNotice("已删除全部 AI 服务配置；工程与分析证据未改变");
  };

  const handleClearApiKeys = () => {
    if (
      !window.confirm(
        "删除所有 AI 服务的 API Key？模型、端点和工程证据会保留。",
      )
    )
      return;
    setConfig((previous) => ({
      ...previous,
      apiKey: "",
      customApiKey: "",
      localProfiles: Object.fromEntries(
        Object.entries(previous.localProfiles ?? {}).map(
          ([endpoint, profile]) => [endpoint, { ...profile, apiKey: "" }],
        ),
      ),
    }));
    clearStoredAiApiKeys();
    setConfigNotice("已删除所有 API Key；模型、端点和工程证据未改变");
  };

  const refreshCliTools = useCallback(async () => {
    setCliToolsLoading(true);
    setCliToolsError("");
    try {
      const result = await listAiCliTools();
      const detectedTools = result.tools.filter((tool) => tool.available);
      setCliTools(detectedTools);
      setSelectedCliToolId((current) => {
        const selected = detectedTools.some((tool) => tool.id === current)
          ? current
          : (detectedTools[0]?.id ?? "");
        if (selected && selected !== current) saveAiCliToolId(selected);
        setSelectedCliModel(loadAiCliModel(selected));
        return selected;
      });
    } catch (reason) {
      setCliTools(Array());
      setCliToolsError(
        reason instanceof Error ? reason.message : String(reason),
      );
    } finally {
      setCliToolsLoading(false);
    }
  }, []);

  const selectedCliTool = cliTools.find(
    (tool) => tool.id === selectedCliToolId,
  );
  const runOfficialModelDiscovery = async () => {
    if (!selectedCliToolId) return;
    setCliModelsLoading(true);
    setCliToolsError("");
    setCliModelDiscovery(null);
    try {
      const result = await discoverAiCliModels(selectedCliToolId);
      setCliModelDiscovery(result);
      setCliTools((current) => current.map((tool) => tool.id === result.toolId ? { ...tool, availableModels: result.models } : tool));
    } catch (reason) {
      setCliToolsError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setCliModelsLoading(false);
    }
  };
  const inspectOfficialAuth = async () => {
    if (!selectedCliToolId) return;
    setCliAuthLoading(true); setCliToolsError("");
    try { setCliAuthStatus(await inspectAiCliAuth(selectedCliToolId)); }
    catch (reason) { setCliToolsError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setCliAuthLoading(false); }
  };
  const launchOfficialAuth = async () => {
    if (!selectedCliToolId) return;
    setCliAuthLoading(true); setCliToolsError("");
    try {
      await launchAiCliAuth(selectedCliToolId);
      setConfigNotice(`已打开 ${selectedCliTool?.name ?? selectedCliToolId} 官方登录终端；完成认证后点击“刷新官方认证状态”核验`);
    } catch (reason) { setCliToolsError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setCliAuthLoading(false); }
  };
  const cliCredentialProviders = selectedCliTool?.credential?.providers ?? [];
  const selectedCliCredentialProvider =
    cliCredentialProviders.find(
      (provider) => provider.id === cliCredentialProviderId,
    ) ?? cliCredentialProviders[0];
  const selectedProviderModels = selectedCliCredentialProvider
    ? (() => {
        const all = selectedCliTool?.availableModels ?? [];
        const filtered = all.filter((model) =>
          model.startsWith(`${selectedCliCredentialProvider.id}/`),
        );
        return filtered.length > 0 ? filtered : all;
      })()
    : Array<string>();
  const saveCliCredential = async () => {
    if (
      !selectedCliTool?.credential?.configurable ||
      !selectedCliCredentialProvider
    )
      return;
    setCliCredentialSaving(true);
    setCliToolsError("");
    try {
      await configureAiCliCredential(
        selectedCliTool.id,
        selectedCliCredentialProvider.id,
        cliCredentialInput,
      );
      setCliCredentialInput("");
      await refreshCliTools();
    } catch (reason) {
      setCliToolsError(
        reason instanceof Error ? reason.message : String(reason),
      );
    } finally {
      setCliCredentialSaving(false);
    }
  };

  useEffect(() => {
    if (showSettings) void refreshCliTools();
  }, [refreshCliTools, showSettings]);

  useEffect(() => {
    if (!showSettings || !selectedCliTool || selectedCliTool.availableModels?.length) return;
    void runOfficialModelDiscovery();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSettings, selectedCliToolId]);

  const activateFreeCloud = () => {
    setConfig(defaultAiConfig());
    setError(null);
    setShowSettings(true);
  };

  const handleNewConversation = () => {
    finalizeSummary("new-session", true);
    startSummarySession();
    setMessages([
      {
        role: "assistant",
        content: "新会话已启动。有什么可以帮你的？",
        timestamp: new Date(),
      },
    ]);
    setInput("");
    setSelectedImages(Array());
    setError(null);
  };

  const currentModels =
    config.provider === "local"
      ? detectedServers.flatMap((s) =>
          s.models.map((m) => ({
            id: m.id,
            label: `${s.name}: ${m.name}${m.size ? ` (${m.size})` : ""}`,
          })),
        )
      : providerInfo.models;

  return (
    <div className="flex h-full bg-[#0d1117]">
      {/* Chat Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Header */}
        <div className="h-12 bg-[#161b22] border-b border-[#30363d] flex items-center justify-between px-4">
          <div className="flex items-center gap-2">
            <Sparkles size={18} className="text-purple-400" />
            <span className="text-sm font-medium text-white">AI 助手</span>
            {!isConfigured && (
              <span className="text-xs bg-yellow-500/20 text-yellow-400 px-2 py-0.5 rounded-full">
                {localServiceWithoutModels ? "Ollama 无可用模型" : "未配置"}
              </span>
            )}
            {selectedCliTool && selectedCliModel ? (
              <span className="text-xs bg-green-500/20 text-green-400 px-2 py-0.5 rounded-full">
                {selectedCliTool.name} / {selectedCliModel}
              </span>
            ) : isConfigured ? (
              <span className="text-xs bg-green-500/20 text-green-400 px-2 py-0.5 rounded-full">
                {providerInfo.icon} {providerInfo.name} /{" "}
                {currentModels.find((m) => m.id === config.model)?.label ||
                  config.model}
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 bg-[#0d1117] rounded-lg px-3 py-1.5">
              <Cpu size={14} className="text-blue-400" />
              <select
                value={selectedChip.id}
                onChange={(e) => {
                  const chip = chips.find((c) => c.id === e.target.value);
                  if (chip) setSelectedChip(chip);
                }}
                className="bg-transparent text-sm text-gray-300 outline-none cursor-pointer"
              >
                {chips.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              onClick={handleNewConversation}
              disabled={isTyping}
              className="p-1.5 text-gray-400 hover:text-white rounded-lg hover:bg-[#1c2128] transition-colors disabled:opacity-40"
              title="新对话"
            >
              <RefreshCw size={16} />
            </button>
            <button
              onClick={() => setShowSettings(true)}
              className="p-1.5 text-gray-400 hover:text-white rounded-lg hover:bg-[#1c2128] transition-colors"
              title="AI 设置"
            >
              <Settings size={16} />
            </button>
          </div>
        </div>

        {/* Error Banner */}
        {error && (
          <div className="bg-red-500/10 border-b border-red-500/30 px-4 py-2 flex items-center justify-between">
            <span className="text-sm text-red-400">{error}</span>
            <div className="flex shrink-0 items-center gap-3">
              {localServiceWithoutModels && (
                <button
                  type="button"
                  onClick={activateFreeCloud}
                  className="text-xs text-blue-300 hover:text-blue-200"
                >
                  切换免费云端
                </button>
              )}
              <button
                onClick={() => setError(null)}
                className="text-red-400 hover:text-red-300"
                aria-label="关闭错误提示"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}

        {previousSummary && (
          <aside
            aria-label="上轮会话摘要"
            className="m-3 mb-0 rounded-lg border border-purple-500/25 bg-purple-500/5 p-3 text-xs text-gray-300"
          >
            <div className="flex items-center justify-between gap-2">
              <b className="text-purple-200">上轮会话摘要</b>
              <span className="text-[10px] text-gray-500">
                {new Date(previousSummary.updatedAt).toLocaleString()}
              </span>
            </div>
            <p className="mt-2 whitespace-pre-wrap leading-5">
              {previousSummary.summary}
            </p>
            <div className="mt-2 flex gap-3">
              <button
                type="button"
                onClick={() =>
                  setInput(
                    `请基于以下上轮会话摘要继续：\n${previousSummary.summary}\n\n`,
                  )
                }
                className="text-purple-300 hover:text-purple-200"
              >
                带摘要继续
              </button>
              <button
                type="button"
                onClick={() => {
                  deleteChatSessionSummary(previousSummary.id);
                  setPreviousSummary(null);
                }}
                className="text-gray-500 hover:text-red-300"
              >
                清除摘要
              </button>
            </div>
          </aside>
        )}

        {/* Messages */}
        <div className="flex-1 overflow-y-auto scrollbar-thin p-4 space-y-4">
          {messages.map((msg, i) => (
            <div
              key={i}
              className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[80%] rounded-xl px-4 py-3 ${
                  msg.role === "user"
                    ? "bg-blue-600 text-white"
                    : "bg-[#161b22] text-gray-200 border border-[#30363d]"
                }`}
              >
                {msg.content &&
                  (msg.role === "assistant" ? (
                    <StructuredMarkdown
                      content={msg.content}
                      live={isTyping && i === messages.length - 1}
                    />
                  ) : (
                    <p className="text-sm whitespace-pre-wrap">{msg.content}</p>
                  ))}
                {msg.images?.length ? (
                  <div className="mt-2 grid max-w-md grid-cols-2 gap-2">
                    {msg.images.map((image) => (
                      <img
                        key={image.id}
                        src={image.dataUrl}
                        alt={image.name}
                        className="max-h-48 w-full rounded-md border border-white/20 object-contain bg-black/20"
                      />
                    ))}
                  </div>
                ) : null}

                {!msg.content && isTyping && i === messages.length - 1 && (
                  <div className="flex gap-1.5 py-1">
                    <Loader2 size={14} className="text-gray-500 animate-spin" />
                    <span className="text-xs text-gray-500">思考中...</span>
                  </div>
                )}

                {msg.code && (
                  <div className="mt-3">
                    <div className="flex items-center justify-between mb-1">
                      <button
                        onClick={() => setShowCode(showCode === i ? null : i)}
                        className="flex items-center gap-1.5 text-xs text-blue-400 hover:text-blue-300"
                      >
                        <Code2 size={12} />
                        {showCode === i ? "隐藏代码" : "显示代码"}
                        {showCode === i ? (
                          <ChevronUp size={12} />
                        ) : (
                          <ChevronDown size={12} />
                        )}
                      </button>
                      <button
                        onClick={() => handleCopyCode(i)}
                        className="flex items-center gap-1 text-xs text-gray-400 hover:text-white"
                      >
                        {copiedIndex === i ? (
                          <Check size={12} />
                        ) : (
                          <Copy size={12} />
                        )}
                        {copiedIndex === i ? "已复制" : "复制"}
                      </button>
                    </div>
                    {showCode === i && (
                      <div className="mt-2 rounded-lg overflow-hidden border border-[#30363d]">
                        <CodeEditor
                          height={200}
                          language="c"
                          value={msg.code}
                          readOnly
                          fontSize={12}
                          ariaLabel="AI 生成代码"
                        />
                      </div>
                    )}
                  </div>
                )}

                <div
                  className={`text-xs mt-1.5 ${msg.role === "user" ? "text-blue-200" : "text-gray-500"}`}
                >
                  {msg.timestamp.toLocaleTimeString()}
                </div>
              </div>
            </div>
          ))}

          {isTyping && messages[messages.length - 1]?.role !== "assistant" && (
            <div className="flex justify-start">
              <div className="bg-[#161b22] border border-[#30363d] rounded-xl px-4 py-3">
                <div className="flex gap-1.5">
                  <div
                    className="w-2 h-2 bg-gray-500 rounded-full animate-bounce"
                    style={{ animationDelay: "0ms" }}
                  />
                  <div
                    className="w-2 h-2 bg-gray-500 rounded-full animate-bounce"
                    style={{ animationDelay: "150ms" }}
                  />
                  <div
                    className="w-2 h-2 bg-gray-500 rounded-full animate-bounce"
                    style={{ animationDelay: "300ms" }}
                  />
                </div>
              </div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Input */}
        <div className="border-t border-[#30363d] bg-[#161b22] p-3">
          {selectedImages.length > 0 && (
            <div className="mb-2">
              <div className="flex flex-wrap gap-2" aria-label="待发送图片">
                {selectedImages.map((image) => (
                  <div
                    key={image.id}
                    className="group relative h-20 w-20 overflow-hidden rounded-lg border border-[#30363d] bg-[#0d1117]"
                  >
                    <img
                      src={image.dataUrl}
                      alt={image.name}
                      className="h-full w-full object-contain"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedImages((current) =>
                          current.filter((item) => item.id !== image.id),
                        )
                      }
                      aria-label={`移除图片 ${image.name}`}
                      className="absolute right-1 top-1 rounded bg-black/70 p-1 text-gray-300 hover:text-white"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
              <p className="mt-1 text-[10px] text-yellow-300">
                所选模型必须支持视觉输入；不支持时服务会返回能力错误，可更换视觉模型后重试。
              </p>
            </div>
          )}
          <div
            className={`flex gap-2 rounded-lg transition-colors ${isDraggingImages ? "bg-blue-500/10 ring-2 ring-blue-500/70" : ""}`}
            onDragEnter={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              setIsDraggingImages(true);
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
            }}
            onDragLeave={(event) => {
              if (
                !event.currentTarget.contains(
                  event.relatedTarget as Node | null,
                )
              )
                setIsDraggingImages(false);
            }}
            onDrop={handleImageDrop}
          >
            <input
              ref={imageInputRef}
              type="file"
              accept={AI_IMAGE_ACCEPT}
              multiple
              onChange={handleImageSelection}
              className="hidden"
              aria-label="选择图片"
            />
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              disabled={
                isTyping ||
                isReadingImages ||
                selectedImages.length >= AI_IMAGE_MAX_COUNT
              }
              aria-label="上传图片"
              title="上传 PNG、JPEG 或 WebP 图片"
              className="flex items-center gap-1.5 px-3 py-2.5 bg-[#0d1117] border border-[#30363d] text-gray-400 hover:text-white hover:border-gray-600 rounded-lg transition-colors disabled:opacity-50"
            >
              <ImagePlus size={16} />
              <span className="text-xs">图片</span>
            </button>
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={handleImagePaste}
              onKeyDown={(e) => e.key === "Enter" && handleSend()}
              placeholder="问我关于嵌入式开发的问题..."
              aria-label="AI 消息输入"
              className="flex-1 bg-[#0d1117] border border-[#30363d] rounded-lg px-3 py-2.5 text-sm text-white placeholder-gray-500 outline-none focus:border-blue-500 transition-colors"
            />
            <button
              onClick={handleSend}
              disabled={
                (!input.trim() && selectedImages.length === 0) ||
                isTyping ||
                isReadingImages ||
                !isConfigured ||
                localServiceWithoutModels
              }
              aria-label="发送消息"
              className="px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors disabled:opacity-50"
            >
              <Send size={16} />
            </button>
          </div>
          <p className="mt-1 text-[10px] text-gray-600">
            支持点击选择、从剪贴板粘贴或拖入 PNG、JPEG、WebP；最多{" "}
            {AI_IMAGE_MAX_COUNT} 张，单张 5 MiB、合计 12 MiB。
          </p>
          <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-gray-500">
            <p>
              {config.provider === "local"
                ? "本地模式：对话和你主动选择的图片发送到配置的本机模型服务；图片不持久化。"
                : `云端模式：当前对话和你主动选择的图片将传输至 ${providerInfo.name}；不会自动上传工程文件，图片不持久化。`}
            </p>
            {!isConfigured && (
              <button
                type="button"
                onClick={() => setShowSettings(true)}
                className="shrink-0 text-blue-300 hover:text-blue-200"
              >
                配置 AI 服务
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Right Sidebar */}
      <div className="w-64 bg-[#161b22] border-l border-[#30363d] flex flex-col">
        <div className="px-3 py-2 border-b border-[#30363d]">
          <span className="text-xs font-semibold text-gray-400 uppercase">
            快捷提示
          </span>
        </div>
        <div className="flex-1 overflow-y-auto scrollbar-thin p-2 space-y-1.5">
          {quickPrompts.map((qp, i) => (
            <button
              key={i}
              onClick={() => handleQuickPrompt(qp.prompt)}
              className="w-full text-left p-2.5 rounded-lg bg-[#0d1117] hover:bg-[#1c2128] transition-colors group"
            >
              <div className="flex items-center gap-2 text-gray-400 group-hover:text-white mb-1">
                <qp.icon size={14} />
                <span className="text-xs font-medium">{qp.label}</span>
              </div>
              <p className="text-xs text-gray-500 line-clamp-2">{qp.prompt}</p>
            </button>
          ))}

          <div className="mt-4 px-2">
            <span className="text-xs font-semibold text-gray-400 uppercase">
              使用技巧
            </span>
            <div className="mt-2 space-y-2 text-xs text-gray-500">
              <div className="flex items-start gap-2">
                <Zap size={12} className="mt-0.5 text-yellow-400 shrink-0" />
                <span>指定芯片型号以获得更准确的代码</span>
              </div>
              <div className="flex items-start gap-2">
                <Terminal
                  size={12}
                  className="mt-0.5 text-green-400 shrink-0"
                />
                <span>粘贴错误信息以获取调试帮助</span>
              </div>
              <div className="flex items-start gap-2">
                <Code2 size={12} className="mt-0.5 text-blue-400 shrink-0" />
                <span>可以要求生成特定外设的代码</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Settings Modal */}
      {showSettings && (
        <div
          className="fixed inset-0 bg-black/60 flex items-center justify-center z-50"
          onClick={() => closeSettings()}
        >
          <div
            className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl border border-[#30363d] bg-[#161b22] p-6 scrollbar-thin"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-white flex items-center gap-2">
                <Settings size={18} className="text-blue-400" />
                AI 设置
              </h2>
              <button
                onClick={() => closeSettings()}
                aria-label="关闭 AI 设置"
                className="text-gray-400 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>

            <section className="mb-4 rounded-lg border border-cyan-500/25 bg-cyan-500/5 p-3" aria-label="Token 使用量">
              <div className="flex items-center justify-between gap-2"><div><h3 className="text-sm font-medium text-cyan-200">Token 使用量</h3><p className="mt-1 text-[10px] leading-4 text-gray-500">仅记录本地估算值，不保存请求内容或密钥；供应商未返回精确 usage 时会标记为估算。</p></div><button type="button" onClick={() => { clearAiTokenUsage(); setTokenUsage([]); }} className="rounded border border-[#30363d] px-2 py-1 text-[10px] text-gray-400">清空</button></div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-center"><div className="rounded bg-[#0d1117] p-2"><b className="block text-sm text-cyan-200">{tokenUsage.reduce((sum, item) => sum + item.inputTokens, 0).toLocaleString()}</b><span className="text-[9px] text-gray-500">输入估算</span></div><div className="rounded bg-[#0d1117] p-2"><b className="block text-sm text-cyan-200">{tokenUsage.reduce((sum, item) => sum + item.outputTokens, 0).toLocaleString()}</b><span className="text-[9px] text-gray-500">输出估算</span></div><div className="rounded bg-[#0d1117] p-2"><b className="block text-sm text-cyan-200">{tokenUsage.length}</b><span className="text-[9px] text-gray-500">请求次数</span></div></div>
              {tokenUsage.length > 0 && <p className="mt-2 truncate text-[10px] text-gray-600">最近：{tokenUsage[tokenUsage.length - 1].provider} / {tokenUsage[tokenUsage.length - 1].model} · {new Date(tokenUsage[tokenUsage.length - 1].at).toLocaleString()}</p>}
            </section>
            <section
              className="mb-4 rounded-lg border border-purple-500/25 bg-purple-500/5 p-3"
              aria-label="本机 AI CLI"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-medium text-purple-200">
                    <Terminal size={14} />
                    本机 AI CLI
                  </h3>
                  <p className="mt-1 text-[10px] leading-4 text-gray-500">
                    由 Local Agent 扫描 Codex、Claude Code 和 OpenCode
                    CLI；它们与下方 HTTP API 服务独立。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void refreshCliTools()}
                  disabled={cliToolsLoading}
                  className="flex shrink-0 items-center gap-1 text-xs text-blue-400 disabled:opacity-50"
                >
                  <RefreshCw
                    size={12}
                    className={cliToolsLoading ? "animate-spin" : ""}
                  />
                  刷新 CLI
                </button>
              </div>
              {cliToolsLoading ? (
                <p className="mt-3 text-xs text-gray-500">
                  正在通过 Local Agent 扫描本机 AI CLI…
                </p>
              ) : cliToolsError ? (
                <div className="mt-3 rounded border border-yellow-500/30 bg-yellow-500/10 p-2 text-xs text-yellow-300">
                  <p>CLI 扫描不可用：{cliToolsError}</p>
                  <p className="mt-1 text-[10px] text-gray-500">
                    请确认 Local Agent 已启动并更新到当前版本，然后重试。
                  </p>
                </div>
              ) : cliTools.length ? (
                <div
                  className="mt-3 space-y-1.5"
                  role="radiogroup"
                  aria-label="选择本机 AI CLI"
                >
                  {cliTools.map((tool) => {
                    const selected = tool.id === selectedCliToolId;
                    return (
                      <button
                        key={tool.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => {
                          setSelectedCliToolId(tool.id);
                          saveAiCliToolId(tool.id);
                          setSelectedCliModel(loadAiCliModel(tool.id));
                          setCliModelDiscovery(null);
                          setCliAuthStatus(null);
                        }}
                        className={`flex w-full items-center justify-between rounded border px-2 py-2 text-left text-xs ${selected ? "border-purple-500 bg-purple-500/15" : "border-[#30363d] bg-[#0d1117] hover:border-purple-500/40"}`}
                      >
                        <span
                          className={
                            selected ? "text-purple-200" : "text-gray-300"
                          }
                        >
                          {tool.name}
                        </span>
                        <span
                          className="text-green-400"
                        >
                          {tool.version || "已检测"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="mt-3 text-xs text-yellow-300">
                  Local Agent 未检测到可用的本机 AI CLI。
                </p>
              )}
              {selectedCliToolId && (
                <div
                  className="mt-3 space-y-3 rounded border border-purple-500/20 bg-[#0d1117] p-3"
                  aria-label="所选 AI CLI 配置"
                >
                  <div>
                    <span className="text-[10px] text-gray-500">当前选择</span>
                    <b className="mt-0.5 block text-xs text-purple-200">
                      {cliTools.find((tool) => tool.id === selectedCliToolId)
                        ?.name ?? selectedCliToolId}
                    </b>
                  </div>
                  {selectedCliToolId === "opencode" && (
                    <section aria-label="OpenCode 官方模型发现" className="rounded border border-blue-500/20 bg-blue-500/5 p-2">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <b className="block text-[10px] text-blue-200">官方模型流程</b>
                          <span className="text-[9px] text-gray-500">点击后由 Local Agent 参数化执行 `opencode models`</span>
                        </div>
                        <button type="button" onClick={() => void runOfficialModelDiscovery()} disabled={cliModelsLoading} className="rounded border border-blue-500/30 px-2 py-1 text-[10px] text-blue-200 disabled:opacity-40">
                          {cliModelsLoading ? "执行中…" : "调用官方指令"}
                        </button>
                      </div>
                      {cliModelDiscovery && (
                        <div className="mt-2 space-y-1 text-[9px] text-gray-500">
                          <p>命令：<code className="text-blue-200">opencode {cliModelDiscovery.command}</code> · {new Date(cliModelDiscovery.executedAt).toLocaleString()} · {cliModelDiscovery.models.length} 个模型{cliModelDiscovery.truncated ? " · 输出已截断" : ""}</p>
                          <pre aria-label="OpenCode 官方模型原始输出" className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-black/30 p-2 text-[9px] text-gray-300 scrollbar-thin">{cliModelDiscovery.stdout || "（官方指令没有返回 stdout）"}</pre>
                        </div>
                      )}
                    </section>
                  )}
                  {selectedCliToolId !== "opencode" && <label className="block text-xs text-gray-400">
                    {selectedCliToolId === "codex" && selectedCliTool?.customProvider ? "Codex 网关模型" : "模型 ID（留空使用 CLI 默认）"}
                    {(() => {
                      const selectedTool = cliTools.find((tool) => tool.id === selectedCliToolId);
                      const availableModels = selectedTool?.availableModels ?? [];
                      return availableModels.length ? (
                        <>
                        <select
                          aria-label="所选 AI CLI 模型 ID"
                          value={selectedCliModel}
                          onChange={(event) => {
                            const value = saveAiCliModel(selectedCliToolId, event.target.value);
                            setSelectedCliModel(value);
                            setCliToolsError("");
                          }}
                          className="field mt-1 text-xs"
                        >
                          <option value="">CLI 默认（实际模型待运行验证）</option>
                          {selectedTool?.configuredModel && !availableModels.includes(selectedTool.configuredModel) && selectedTool.configuredModel !== selectedCliModel && <option value={selectedTool.configuredModel}>{selectedTool.configuredModel}（Codex 当前配置）</option>}
                          {!availableModels.includes(selectedCliModel) && selectedCliModel && <option value={selectedCliModel}>{selectedCliModel}（已保存，当前未发现）</option>}
                          {availableModels.map((model) => <option key={model} value={model}>{model}</option>)}
                        </select>
                        {selectedTool?.customProvider && <details className="mt-2 text-[10px] text-gray-500"><summary className="cursor-pointer">使用未列出的网关模型 ID</summary><input aria-label="手动输入 Codex 网关模型 ID" value={selectedCliModel} onChange={(event) => setSelectedCliModel(event.target.value)} onBlur={() => { try { setSelectedCliModel(saveAiCliModel(selectedCliToolId, selectedCliModel)); setCliToolsError(""); } catch (reason) { setCliToolsError(reason instanceof Error ? reason.message : String(reason)); } }} className="field mt-1 text-xs" /></details>}
                        </>
                      ) : (
                    <input
                      aria-label="所选 AI CLI 模型 ID"
                      value={selectedCliModel}
                      onChange={(event) =>
                        setSelectedCliModel(event.target.value)
                      }
                      onBlur={() => {
                        try {
                          setSelectedCliModel(
                            saveAiCliModel(selectedCliToolId, selectedCliModel),
                          );
                          setCliToolsError("");
                        } catch (reason) {
                          setCliToolsError(
                            reason instanceof Error
                              ? reason.message
                              : String(reason),
                          );
                        }
                      }}
                      placeholder="由 CLI 账户或本机配置决定"
                      className="field mt-1 text-xs"
                    />
                      );
                    })()}
                  </label>}
                  {selectedCliToolId === "codex" && selectedCliTool?.customProvider && <p className="text-[10px] leading-4 text-gray-500">{selectedCliTool.modelCatalogSource === "local-cache" ? "模型清单来自本机 Codex 缓存" : "未发现本机 Codex 模型缓存，可手动填写模型 ID"}；网关实际可用性以任务运行结果为准。官方登录状态不用于判断网关连接。</p>}
                  {selectedCliTool?.officialAuth && !selectedCliTool.customProvider && (
                    <section aria-label="AI CLI 官方认证" className="rounded border border-green-500/20 bg-green-500/5 p-3">
                      <b className="text-[10px] text-green-200">{selectedCliTool.name} 官方认证流程</b>
                      <p className="mt-1 text-[9px] leading-4 text-gray-500">可以打开官方交互登录，也可以在下方选择服务商并输入临时 Key；两种方式的实际任务都由官方 CLI 执行。</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button type="button" onClick={() => void launchOfficialAuth()} disabled={cliAuthLoading} className="rounded border border-green-500/30 px-2 py-1 text-[10px] text-green-200 disabled:opacity-40">打开官方登录</button>
                        <button type="button" onClick={() => void inspectOfficialAuth()} disabled={cliAuthLoading} className="rounded border border-[#30363d] px-2 py-1 text-[10px] text-gray-300 disabled:opacity-40">{cliAuthLoading ? "执行中…" : "刷新官方认证状态"}</button>
                      </div>
                      {cliAuthStatus && <div className="mt-2 text-[9px] text-gray-500"><p>命令：<code className="text-green-200">{selectedCliTool.id} {cliAuthStatus.command}</code> · 退出码 {cliAuthStatus.exitCode} · {new Date(cliAuthStatus.executedAt).toLocaleString()}</p><pre aria-label="AI CLI 官方认证原始输出" className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-black/30 p-2 text-gray-300 scrollbar-thin">{cliAuthStatus.stdout || "（官方指令没有返回输出）"}</pre></div>}
                    </section>
                  )}
                  <label className="block text-xs text-gray-400">
                    执行权限
                    <select
                      aria-label="所选 AI CLI 执行权限"
                      value={cliAccessMode}
                      onChange={(event) => {
                        const value = event.target.value as AiCliAccessMode;
                        setCliAccessMode(value);
                        saveAiCliAccessMode(value);
                      }}
                      className="field mt-1 text-xs"
                    >
                      <option value="elevated">完整本机权限（含 .git）</option>
                      <option value="workspace-write">仅当前工程可写</option>
                      <option value="read-only">只读分析</option>
                    </select>
                  </label>
                  <label className="block text-xs text-gray-400">
                    无输出超时（分钟）
                    <input
                      aria-label="所选 AI CLI 无输出超时（分钟）"
                      type="number"
                      min={AI_CLI_IDLE_TIMEOUT_MINUTES.min}
                      max={AI_CLI_IDLE_TIMEOUT_MINUTES.max}
                      value={cliIdleTimeoutMinutes}
                      onChange={(event) => {
                        const value = Number(event.target.value);
                        if (
                          !Number.isInteger(value) ||
                          value < AI_CLI_IDLE_TIMEOUT_MINUTES.min ||
                          value > AI_CLI_IDLE_TIMEOUT_MINUTES.max
                        )
                          return;
                        setCliIdleTimeoutMinutes(value);
                        saveAiCliIdleTimeoutMinutes(value);
                      }}
                      className="field mt-1 text-xs"
                    />
                  </label>
                  {selectedCliTool?.credential && !selectedCliTool.customProvider && (
                    <section
                      aria-label="所选 AI CLI 凭据"
                      className="rounded border border-[#30363d] p-3"
                    >
                      <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[10px]">
                        <span className="text-gray-500">认证状态</span>
                        <b className="truncate text-gray-300">
                          {selectedCliTool.credential.state === "configured"
                            ? selectedCliTool.credential.source
                            : "未能验证 CLI 登录"}
                        </b>
                        <span className="text-gray-500">账号</span>
                        <span className="text-gray-400">
                          {selectedCliTool.credential.account ||
                            "CLI 未安全暴露"}
                        </span>
                      </div>
                      {cliCredentialProviders.length > 0 && (
                        <div className="mt-2 space-y-1">
                          {cliCredentialProviders.map((provider) => (
                            <div
                              key={provider.id}
                              className="grid grid-cols-[6rem_1fr] gap-2 text-[9px]"
                            >
                              <b className="truncate text-gray-400">
                                {provider.name}
                              </b>
                              <span
                                className={
                                  provider.state === "configured"
                                    ? "truncate text-green-300"
                                    : "truncate text-gray-600"
                                }
                              >
                                {provider.state === "configured"
                                  ? `已配置 · ${provider.fingerprint}`
                                  : "未配置"}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      {selectedCliTool.credential.configurable &&
                        selectedCliCredentialProvider && (
                          <div className="mt-3 grid grid-cols-[7rem_1fr_auto] gap-2">
                            <select
                              aria-label="所选 AI CLI 凭据供应商"
                              value={selectedCliCredentialProvider.id}
                              onChange={(event) => {
                                setCliCredentialProviderId(event.target.value);
                                setCliCredentialInput("");
                                if (
                                  selectedCliModel &&
                                  !selectedCliModel.startsWith(`${event.target.value}/`)
                                ) {
                                  setSelectedCliModel("");
                                  saveAiCliModel(selectedCliToolId, "");
                                }
                              }}
                              className="field text-xs"
                            >
                              {cliCredentialProviders.map((provider) => (
                                <option key={provider.id} value={provider.id}>
                                  {provider.name}
                                </option>
                              ))}
                            </select>
                            {selectedCliCredentialProvider.environmentVariable ? (
                              <>
                                <input
                                  type="password"
                                  autoComplete="off"
                                  aria-label="所选 AI CLI API Key"
                                  value={cliCredentialInput}
                                  onChange={(event) =>
                                    setCliCredentialInput(event.target.value)
                                  }
                                  maxLength={4096}
                                  placeholder={`输入 ${selectedCliCredentialProvider.name} API Key`}
                                  className="field min-w-0 text-xs"
                                />
                                <button
                                  type="button"
                                  disabled={cliCredentialSaving}
                                  onClick={() => void saveCliCredential()}
                                  className="rounded border border-purple-500/30 px-2 text-[10px] text-purple-300 disabled:opacity-40"
                                >
                                  {cliCredentialSaving
                                    ? "应用中…"
                                    : cliCredentialInput
                                      ? "应用"
                                      : "清除"}
                                </button>
                              </>
                            ) : (
                              <span className="col-span-2 text-[10px] text-gray-500">
                                无需 API Key，直接使用 CLI 内置凭据
                              </span>
                            )}
                          </div>
                        )}
                      {selectedCliToolId === "opencode" &&
                        selectedCliCredentialProvider && (
                          <label className="mt-3 block text-xs text-gray-400">
                            {selectedCliCredentialProvider.name} 模型
                            <select
                              aria-label="所选 OpenCode 供应商模型"
                              value={
                                selectedProviderModels.includes(selectedCliModel)
                                  ? selectedCliModel
                                  : ""
                              }
                              onChange={(event) => {
                                const value = saveAiCliModel(
                                  selectedCliToolId,
                                  event.target.value,
                                );
                                setSelectedCliModel(value);
                                setCliToolsError("");
                              }}
                              disabled={!selectedProviderModels.length}
                              className="field mt-1 text-xs disabled:opacity-50"
                            >
                              <option value="">
                                {selectedProviderModels.length
                                  ? "请选择具体模型"
                                  : "请先点击上方“调用官方指令”发现模型"}
                              </option>
                              {selectedProviderModels.map((model) => (
                                <option key={model} value={model}>
                                  {model}
                                </option>
                              ))}
                            </select>
                            <span className="mt-1 block text-[9px] text-gray-500">
                              仅显示 OpenCode 官方清单中属于当前供应商的模型；留空时使用 CLI 默认模型。
                            </span>
                          </label>
                        )}
                      <p className="mt-2 text-[9px] leading-4 text-yellow-300/70">
                        完整 Key 永不回显；凭据由 Local Agent 在本机加密持久化，
                        不写入浏览器、工程档案或导出文件。点击“清除”可单独删除当前供应商凭据；
                        已有 CLI 登录凭据仍由对应 CLI 管理。
                      </p>
                    </section>
                  )}
                  <p className="text-[10px] leading-4 text-yellow-300/80">
                    工程中心只读取这里保存的工具、模型、权限和超时，不再提供重复配置入口。
                  </p>
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  clearAiCliPreferences();
                  setSelectedCliToolId("");
                  setSelectedCliModel("");
                  setCliAccessMode("elevated");
                  setCliIdleTimeoutMinutes(AI_CLI_IDLE_TIMEOUT_MINUTES.default);
                  setCliToolsError("");
                }}
                className="mt-3 w-full rounded border border-red-500/30 px-2 py-1.5 text-xs text-red-300 hover:bg-red-500/10"
              >
                删除 AI CLI 本地配置（工具、模型、权限和超时）
              </button>
            </section>

            {/* Provider Selection */}
            <div className="mb-4">
              <label className="block text-sm text-gray-400 mb-2">
                服务提供方
              </label>
              <div className="grid grid-cols-2 gap-2">
                {PROVIDER_ORDER.map((key) => {
                  const p = AI_PROVIDERS[key];
                  const isActive = config.provider === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        if (key === "local") setServerLoading(true);
                        setConfig((prev) => ({
                          ...prev,
                          schemaVersion: 3,
                          provider: key,
                          model: p.defaultModel,
                          apiKey: key === prev.provider ? prev.apiKey : "",
                        }));
                      }}
                      className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-sm transition-all ${isActive ? "bg-blue-500/20 border-blue-500 text-blue-300" : "bg-[#0d1117] border-[#30363d] text-gray-400 hover:border-gray-600"}`}
                    >
                      <span className="text-base">{p.icon}</span>
                      <span className="truncate">{p.name}</span>
                      {key === "openrouter" ? (
                        <span className="ml-auto text-[10px] bg-emerald-500/20 text-emerald-400 px-1.5 py-0.5 rounded">
                          云端优先
                        </span>
                      ) : (
                        !p.requiresKey && (
                          <>
                            {key === "huggingface" ? (
                              <span
                                className="ml-auto text-[10px] bg-yellow-500/20 text-yellow-400 px-1.5 py-0.5 rounded"
                                title="在线部署时可能受浏览器 CORS 限制"
                              >
                                受限
                              </span>
                            ) : key === "local" ? (
                              <span className="ml-auto text-[10px] bg-blue-500/20 text-blue-400 px-1.5 py-0.5 rounded">
                                本地
                              </span>
                            ) : (
                              <span className="ml-auto text-[10px] bg-emerald-500/20 text-emerald-400 px-1.5 py-0.5 rounded">
                                免费
                              </span>
                            )}
                          </>
                        )
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="mt-2 bg-[#0d1117] border border-[#30363d] rounded-lg px-3 py-2">
                <p className="text-xs text-gray-400">
                  💡 <span className="text-gray-300 font-medium">默认</span>
                  ：网页端优先使用{" "}
                  <span className="text-blue-400">OpenRouter</span>
                  ；需要源码留在本机时切换到 Ollama 或 LM Studio。
                </p>
                <p className="text-xs text-gray-500 mt-1">
                  Hugging Face 在本地开发环境（localhost）正常工作，GitHub Pages
                  部署可能受限
                </p>
              </div>
            </div>

            {/* API Key (for providers that require it) */}
            {providerInfo.requiresKey && config.provider !== "custom" && (
              <div className="mb-4">
                <label className="block text-sm text-gray-400 mb-2">
                  API Key
                </label>
                <div className="relative">
                  <Key
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500"
                  />
                  <input
                    type="password"
                    value={config.apiKey}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, apiKey: e.target.value }))
                    }
                    placeholder={`输入 ${providerInfo.name} API Key`}
                    className="w-full bg-[#0d1117] border border-[#30363d] rounded-lg pl-9 pr-3 py-2 text-sm text-white placeholder-gray-600 outline-none focus:border-blue-500"
                  />
                </div>
                {config.provider === "gemini" && (
                  <a
                    href="https://aistudio.google.com/apikey"
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1.5 inline-block text-xs text-blue-300 hover:underline"
                  >
                    打开 Gemini API Key 页面
                  </a>
                )}
                {config.provider === "openrouter" && (
                  <a
                    href="https://openrouter.ai/keys"
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1.5 inline-block text-xs text-blue-300 hover:underline"
                  >
                    免费登录并获取 OpenRouter API Key
                  </a>
                )}
                <p className="mt-2 text-[10px] text-yellow-300">
                  云端请求会发送当前对话和所选芯片信息；不会自动读取或上传本地工程。
                </p>
              </div>
            )}

            {/* Custom Provider Fields */}
            {config.provider === "custom" && (
              <div className="mb-4 space-y-3">
                <div>
                  <label className="block text-sm text-gray-400 mb-2">
                    API 端点
                  </label>
                  <input
                    type="text"
                    value={config.customEndpoint}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        customEndpoint: e.target.value,
                      }))
                    }
                    placeholder="https://api.example.com/v1/chat/completions"
                    className="w-full bg-[#0d1117] border border-[#30363d] rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-sm text-gray-400 mb-2">
                    API Key{localServerNeedsKey ? "" : "（可选）"}
                  </label>
                  <input
                    type="password"
                    value={config.customApiKey}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        customApiKey: e.target.value,
                      }))
                    }
                    placeholder="输入自定义 API Key"
                    className="w-full bg-[#0d1117] border border-[#30363d] rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 outline-none focus:border-blue-500"
                  />
                </div>
              </div>
            )}

            {/* Local Provider Fields */}
            {config.provider === "local" && (
              <div className="mb-4 space-y-3">
                {/* Auto-detected servers */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="block text-sm text-gray-400">
                      本地服务器
                    </label>
                    <button
                      type="button"
                      onClick={async () => {
                        const controller = new AbortController();
                        setServerLoading(true);
                        try {
                          applyDetectedServers(
                            await detectLocalServersWithRetry(
                              controller.signal,
                            ),
                          );
                        } catch {
                          setServerLoading(false);
                        }
                      }}
                      className="text-xs text-blue-400 hover:text-blue-300 flex items-center gap-1"
                    >
                      <RefreshCw
                        size={12}
                        className={serverLoading ? "animate-spin" : ""}
                      />
                      刷新
                    </button>
                  </div>
                  {serverLoading ? (
                    <div className="flex items-center justify-center py-4 text-gray-500 text-xs">
                      <Loader2 size={14} className="animate-spin mr-2" />
                      检测中...
                    </div>
                  ) : detectedServers.length > 0 ? (
                    <div className="space-y-2">
                      {detectedServers.map((server) => (
                        <button
                          key={server.chatUrl}
                          type="button"
                          disabled={!server.models.length}
                          onClick={() => {
                            const firstModel = server.models[0];
                            if (firstModel) {
                              if (
                                !config.localProfiles?.[server.chatUrl] &&
                                Object.keys(config.localProfiles ?? {})
                                  .length >= 16
                              )
                                setConfigNotice(
                                  "已达到 16 个服务配置上限；保存新配置时将移除最久未更新的服务配置",
                                );
                              setConfig((prev) => ({
                                ...prev,
                                model:
                                  prev.localProfiles?.[server.chatUrl]?.model &&
                                  server.models.some(
                                    (model) =>
                                      model.id ===
                                      prev.localProfiles?.[server.chatUrl]
                                        ?.model,
                                  )
                                    ? prev.localProfiles[server.chatUrl].model
                                    : firstModel.id,
                                customEndpoint: localProxyUrl(server.chatUrl),
                                customApiKey:
                                  prev.localProfiles?.[server.chatUrl]
                                    ?.apiKey ?? "",
                              }));
                            }
                          }}
                          className={`w-full text-left p-2 rounded-lg border transition-all disabled:cursor-not-allowed ${!server.models.length ? "border-yellow-500/30 bg-yellow-500/10" : config.customEndpoint?.includes(server.chatUrl) ? "bg-blue-500/20 border-blue-500" : "bg-[#0d1117] border-[#30363d] hover:border-gray-600"}`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-sm text-white font-medium">
                              {server.name}
                            </span>
                            <span className="text-xs text-gray-500">
                              {server.models.length} 个模型
                            </span>
                          </div>
                          <div className="text-xs text-gray-400 mt-1">
                            {server.url}
                            {server.version ? ` · v${server.version}` : ""}
                          </div>
                          {server.kind === "opencode" && (
                            <div className="mt-1.5 text-xs text-blue-300">
                              OpenCode 本地服务 · 可填 API Key ·
                              支持在下方切换模型
                            </div>
                          )}
                          {!server.models.length && (
                            <div className="mt-1.5 text-xs text-yellow-300">
                              服务已启动，但尚未安装模型。运行：
                              <code className="rounded bg-yellow-500/20 px-1">
                                ollama pull qwen2.5:7b
                              </code>
                            </div>
                          )}
                          {config.customEndpoint?.includes(server.chatUrl) && (
                            <dl
                              aria-label={`${server.name} 当前配置`}
                              className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 rounded border border-blue-500/20 bg-black/20 px-2 py-1.5 text-[10px]"
                            >
                              <dt className="text-gray-500">当前模型</dt>
                              <dd
                                className="truncate text-blue-200"
                                title={config.model}
                              >
                                {config.model}
                              </dd>
                              <dt className="text-gray-500">API Key</dt>
                              <dd
                                className={
                                  config.customApiKey
                                    ? "font-mono text-green-300"
                                    : "text-yellow-300"
                                }
                              >
                                {maskedApiKey(config.customApiKey ?? "")}
                              </dd>
                            </dl>
                          )}
                          <div className="flex flex-wrap gap-1 mt-1.5">
                            {server.models.slice(0, 3).map((m) => (
                              <span
                                key={m.id}
                                className={`text-[10px] px-1.5 py-0.5 rounded ${config.model === m.id ? "bg-blue-500/30 text-blue-300" : "bg-gray-700 text-gray-400"}`}
                              >
                                {m.name}
                                {m.size ? ` (${m.size})` : ""}
                              </span>
                            ))}
                            {server.models.length > 3 && (
                              <span className="text-[10px] text-gray-500">
                                +{server.models.length - 3}
                              </span>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="bg-yellow-500/10 border border-yellow-500/30 rounded-lg px-3 py-2.5">
                      <p className="text-xs text-yellow-400 font-medium mb-1">
                        未检测到本地 AI 服务
                      </p>
                      <p className="text-xs text-gray-400">
                        请先启动以下任一 OpenAI 兼容本地服务：
                      </p>
                      <p className="text-xs text-gray-500 mt-0.5">
                        • Ollama: 运行{" "}
                        <code className="bg-yellow-500/20 px-1 rounded">
                          ollama serve
                        </code>
                      </p>
                      <p className="text-xs text-gray-500">
                        • LM Studio: 启动并开启 Local Server
                      </p>
                      <p className="text-xs text-gray-500">
                        •
                        其他：LocalAI、llama.cpp、vLLM、Jan、GPT4All、KoboldCpp
                      </p>
                    </div>
                  )}
                </div>

                {/* Manual endpoint */}
                <div>
                  <label className="block text-sm text-gray-400 mb-2">
                    API 端点
                  </label>
                  <input
                    type="text"
                    value={config.customEndpoint || ""}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        customEndpoint: e.target.value,
                      }))
                    }
                    placeholder="http://localhost:11434/v1/chat/completions"
                    className="w-full bg-[#0d1117] border border-[#30363d] rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-sm text-gray-400 mb-2">
                    API Key（可选）
                  </label>
                  <input
                    type="password"
                    value={config.customApiKey || ""}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        customApiKey: e.target.value,
                        ...(selectedLocalServer
                          ? {
                              localProfiles: {
                                ...prev.localProfiles,
                                [selectedLocalServer.chatUrl]: localProfile(
                                  prev.model,
                                  e.target.value,
                                ),
                              },
                            }
                          : {}),
                      }))
                    }
                    placeholder={
                      localServerNeedsKey
                        ? `${selectedLocalServer?.name || "本地服务器"} API Key`
                        : "Ollama 不需要 API Key"
                    }
                    className="w-full bg-[#0d1117] border border-[#30363d] rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 outline-none focus:border-blue-500"
                  />
                  {selectedLocalServer && (
                    <div className="mt-2 flex flex-wrap justify-end gap-3 text-xs">
                      <button
                        type="button"
                        disabled={!config.customApiKey}
                        onClick={() => {
                          setConfig((prev) => ({
                            ...prev,
                            customApiKey: "",
                            localProfiles: {
                              ...prev.localProfiles,
                              [selectedLocalServer.chatUrl]: localProfile(
                                prev.model,
                                "",
                              ),
                            },
                          }));
                          setConfigNotice(
                            "已清除当前服务 Key；模型与其他服务配置未改变",
                          );
                        }}
                        className="text-yellow-300 hover:text-yellow-200 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        清除当前服务 Key
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (
                            !window.confirm(
                              `重置 ${selectedLocalServer.name} 的模型和 Key？其他服务及工程证据不会改变。`,
                            )
                          )
                            return;
                          setConfig((prev) => ({
                            ...prev,
                            model:
                              selectedLocalServer.models[0]?.id ?? prev.model,
                            customApiKey: "",
                            localProfiles: Object.fromEntries(
                              Object.entries(prev.localProfiles ?? {}).filter(
                                ([endpoint]) =>
                                  endpoint !== selectedLocalServer.chatUrl &&
                                  endpoint !== prev.customEndpoint,
                              ),
                            ),
                          }));
                          setConfigNotice(
                            "已重置当前服务配置；其他服务和工程证据未改变",
                          );
                        }}
                        className="text-red-300 hover:text-red-200"
                      >
                        重置当前服务配置
                      </button>
                    </div>
                  )}
                  <label className="mt-3 flex items-start gap-2 rounded border border-[#30363d] bg-[#0d1117] p-2 text-xs text-gray-300">
                    <input
                      type="checkbox"
                      checked={config.persistSecrets ?? false}
                      onChange={(event) =>
                        setConfig((prev) => ({
                          ...prev,
                          persistSecrets: event.target.checked,
                        }))
                      }
                      className="mt-0.5"
                    />
                    <span>
                      <b className="block font-medium">
                        在此浏览器中记住 API Key
                      </b>
                      <small className="mt-0.5 block text-[10px] leading-4 text-gray-500">
                        默认开启，本地模型、端点和 Key
                        会在刷新或重启后恢复；关闭后 Key
                        只保留到当前浏览器会话。
                      </small>
                    </span>
                  </label>
                  <p className="mt-2 text-[10px] text-gray-600">
                    最多保留 16
                    个本地服务配置；超出时按最近更新时间保留最新配置。
                  </p>
                </div>

                {/* CORS Instructions */}
                <div className="bg-yellow-500/10 border border-yellow-500/30 rounded-lg px-3 py-2">
                  <p className="text-xs text-yellow-400 font-bold mb-1">
                    ⚠️ 重要：必须配置 CORS 才能使用
                  </p>
                  <p className="text-xs text-yellow-400">
                    由于网站部署在 github.io，浏览器会阻止直接访问
                    localhost。请选择以下一种方式：
                  </p>
                  <p className="text-xs text-gray-400 mt-1">
                    方法 1（推荐）：使用 EmbedKit 代理
                  </p>
                  <p className="text-xs text-gray-500 ml-2">
                    1. 在终端运行：
                    <code className="bg-yellow-500/20 px-1 rounded">
                      cd EmbedKit/proxy &amp;&amp; npm start
                    </code>
                  </p>
                  <p className="text-xs text-gray-500 ml-2">
                    2. 上方会自动检测到你的本地服务，点击即可配置
                  </p>
                  <p className="text-xs text-gray-400 mt-1">
                    方法 2：配置服务器 CORS
                  </p>
                  <p className="text-xs text-gray-500 ml-2">
                    Ollama：
                    <code className="bg-yellow-500/20 px-1 rounded">
                      OLLAMA_ORIGINS=*
                    </code>{" "}
                    环境变量后重启
                  </p>
                  <p className="text-xs text-gray-500 ml-2">
                    LM Studio：Settings → Security → 勾选 "CORS"
                  </p>
                </div>
              </div>
            )}

            {/* Hugging Face Notice */}
            {config.provider === "huggingface" && (
              <div className="mb-4 bg-yellow-500/10 border border-yellow-500/30 rounded-lg px-3 py-2">
                <p className="text-xs text-yellow-400">
                  ⚠️ Hugging Face 在线部署时可能因浏览器 CORS
                  限制无法使用。如遇"Failed to fetch"错误，请切换为
                  OpenRouter（有免费模型）或使用模拟模式。
                </p>
              </div>
            )}

            {/* Model Selection */}
            <div className="mb-4">
              <label
                htmlFor="ai-model-select"
                className="block text-sm text-gray-400 mb-2"
              >
                模型
              </label>
              <select
                id="ai-model-select"
                value={config.model}
                disabled={localServiceWithoutModels}
                onChange={(e) => {
                  const nextModel = e.target.value;
                  setConfig((prev) => ({
                    ...prev,
                    model: nextModel,
                    ...(selectedLocalServer
                      ? {
                          localProfiles: {
                            ...prev.localProfiles,
                            [selectedLocalServer.chatUrl]: localProfile(
                              nextModel,
                              prev.customApiKey ?? "",
                            ),
                          },
                        }
                      : {}),
                  }));
                }}
                className="w-full bg-[#0d1117] border border-[#30363d] rounded-lg px-3 py-2 text-sm text-white outline-none focus:border-blue-500"
              >
                {localServiceWithoutModels && (
                  <option value={config.model}>请先安装 Ollama 模型</option>
                )}
                {currentModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            {configNotice && (
              <p
                role="status"
                className="mb-3 rounded border border-green-500/20 bg-green-500/5 px-3 py-2 text-xs text-green-300"
              >
                {configNotice}
              </p>
            )}

            {/* Status & Actions */}
            <div className="flex items-center justify-between">
              <div
                className={`text-xs px-2 py-1 rounded-full ${isConfigured ? "bg-green-500/20 text-green-400" : "bg-yellow-500/20 text-yellow-400"}`}
              >
                {isConfigured
                  ? "✓ 已配置"
                  : localServiceWithoutModels
                    ? "缺少本地模型"
                    : "未配置"}
              </div>
              <div className="flex gap-2">
                {(config.apiKey || config.customApiKey) && (
                  <button
                    onClick={handleClearApiKeys}
                    className="text-xs text-yellow-400 hover:text-yellow-300 px-2 py-1"
                  >
                    删除 API Key
                  </button>
                )}
                <button
                  onClick={handleClearConfig}
                  className="text-xs text-red-400 hover:text-red-300 px-2 py-1"
                >
                  删除全部 API 配置
                </button>
                <button
                  onClick={() => closeSettings()}
                  className="text-sm bg-blue-600 hover:bg-blue-500 text-white px-4 py-1.5 rounded-lg transition-colors"
                >
                  完成
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
