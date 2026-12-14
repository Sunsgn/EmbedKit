import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import {
  Bot,
  FolderPlus,
  History,
  ImagePlus,
  Loader2,
  Send,
  Settings,
  Square,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import type { EngineeringProject } from "../../types/product";
import {
  saveProjectLocalBinding,
  type ProjectLocalBinding,
} from "../../services/projectLocalBindings";
import {
  cancelAiCliMessage,
  closeAiCliSession,
  configureAiCliCredential,
  createAiCliSession,
  getAiCliSession,
  listAiCliTools,
  sendAiCliMessage,
  type AiCliAccessMode,
  type AiCliSession,
  type AiCliTool,
} from "../../services/aiCli";
import {
  clearProjectCliAuthorization,
  clearStoredSession,
  getProjectCliAuthorization,
  loadStoredSession,
  saveProjectCliAuthorization,
  saveStoredSession,
} from "../../services/projectCliAuthorization";
import {
  revokeLocalPath,
  type LocalPathSelection,
} from "../../services/localFiles";
import {
  buildChatSessionSummary,
  createChatSessionSummaryId,
  deleteChatSessionSummary,
  listChatSessionSummaries,
  saveChatSessionSummary,
  type ChatSummaryReason,
} from "../../services/chatSessionSummaries";
import {
  AI_CLI_IDLE_TIMEOUT_MINUTES,
  clearAiCliPreferences,
  loadAiCliAccessMode,
  loadAiCliIdleTimeoutMinutes,
  saveAiCliAccessMode,
  saveAiCliIdleTimeoutMinutes,
} from "../../services/aiCliPreferences";
import {
  deleteProjectAiLinkedPath,
  loadProjectAiLinkedPaths,
  loadProjectAiRelatedProjectIds,
  MAX_AI_RELATED_PROJECTS,
  saveProjectAiLinkedPath,
  saveProjectAiRelatedProjectIds,
} from "../../services/projectAiRelatedProjects";
import {
  createProjectBinding,
  revokeProjectBinding,
} from "../../services/projectScan";
import LocalDirectoryBrowser from "../../components/LocalDirectoryBrowser";
import StructuredMarkdown from "../../components/StructuredMarkdown";
import {
  AI_IMAGE_ACCEPT,
  AI_IMAGE_MAX_COUNT,
  AI_IMAGE_MAX_TOTAL_BYTES,
  getAiImageFilesFromClipboard,
  readAiImageAttachment,
  type AiImageAttachment,
} from "../../services/aiImageInput";

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  images?: Array<AiImageAttachment>;
  queueId?: string;
  queueState?: "queued" | "sending" | "cancelled";
};
type QueuedCorrection = { id: string; prompt: string };
const CORRECTION_PROMPT_PREFIX =
  "请在不丢失已有工程证据的前提下，按以下修正方向调整后续方案：\n\n";
const buildCorrectionPrompt = (prompt: string) =>
  `${CORRECTION_PROMPT_PREFIX}${prompt}`;
export interface RelatedAiProjectPath {
  id: string;
  name: string;
  path: string;
  bindingId: string;
  source?: "system-project" | "linked-path";
}
const normalizeLocalPath = (input: string) => {
  const replaced = input
    .trim()
    .replace(/\//g, "\\")
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\/i, "");
  const unc = replaced.startsWith("\\\\"),
    collapsed = replaced.replace(/\\+/g, "\\"),
    parts = (unc ? collapsed.replace(/^\\/, "") : collapsed).split("\\"),
    resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (
        resolved.length > 1 ||
        (resolved.length === 1 && !/^[a-z]:$/i.test(resolved[0]))
      )
        resolved.pop();
      continue;
    }
    resolved.push(part);
  }
  return `${unc ? "\\\\" : ""}${resolved.join("\\")}`
    .replace(/\\+$/, "")
    .toLocaleLowerCase();
};
const samePath = (left: string, right: string) =>
  Boolean(left && right) &&
  normalizeLocalPath(left) === normalizeLocalPath(right);
const summaryReasonLabels: Record<ChatSummaryReason, string> = {
  active: "自动保存",
  disconnect: "连接中断",
  refresh: "页面刷新",
  manual: "主动关闭",
  "new-session": "新建会话",
  "model-switch": "切换模型",
};

const isProjectBindingError = (reason: unknown) =>
  reason instanceof Error &&
  [
    "PROJECT_BINDING_MISSING",
    "PROJECT_BINDING_UNAVAILABLE",
    "PROJECT_BINDING_CHANGED",
  ].includes(String((reason as Error & { code?: string }).code ?? ""));
const requireAdditionalDirectories = async (
  created: AiCliSession,
  expectedCount: number,
) => {
  if (!expectedCount || created.additionalDirectoryCount === expectedCount)
    return;
  await closeAiCliSession(created.id).catch(() => undefined);
  throw new Error(
    "当前 Local Agent 未确认其他项目路径，请更新 Local Agent 后重新连接。",
  );
};

export default function ProjectCliChat({
  project,
  binding,
  relatedProjects = Array(),
  preferredToolId = "",
  preferredModel = "",
  availableTools,
  onOpenAiSettings,
  onObservedModel,
}: {
  project: EngineeringProject;
  binding: ProjectLocalBinding | null;
  relatedProjects?: Array<RelatedAiProjectPath>;
  preferredToolId?: string;
  preferredModel?: string;
  availableTools?: AiCliTool[] | null;
  onOpenAiSettings?: () => void;
  onObservedModel?: (projectId: string, toolId: string, model: string) => void;
}) {
  const summaryScopeId = `project:${project.id}`;
  const [tools, setTools] = useState<AiCliTool[]>([]),
    [toolId, setToolId] = useState(""),
    [session, setSession] = useState<AiCliSession | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]),
    [input, setInput] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [connecting, setConnecting] = useState(false),
    [running, setRunning] = useState(false),
    [authorizing, setAuthorizing] = useState(false);
  const [selectedImages, setSelectedImages] =
    useState<Array<AiImageAttachment>>(Array());
  const [isReadingImages, setIsReadingImages] = useState(false),
    [isDraggingImages, setIsDraggingImages] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [summaries, setSummaries] = useState(() =>
    listChatSessionSummaries(summaryScopeId),
  );
  const [idleTimeoutMinutes, setIdleTimeoutMinutes] = useState(
    loadAiCliIdleTimeoutMinutes,
  );
  const [accessMode, setAccessMode] =
    useState<AiCliAccessMode>(loadAiCliAccessMode);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedRelatedProjectIds, setSelectedRelatedProjectIds] = useState(
    () => loadProjectAiRelatedProjectIds(project.id),
  );
  const [linkedPaths, setLinkedPaths] = useState(() =>
    loadProjectAiLinkedPaths(project.id),
  );
  const [linkingPath, setLinkingPath] = useState(false),
    [linkBrowserOpen, setLinkBrowserOpen] = useState(false);
  const [restoreChecked, setRestoreChecked] = useState(false);
  const [recoveredBindingId, setRecoveredBindingId] = useState("");
  const [bindingNeedsReauthorization, setBindingNeedsReauthorization] =
    useState(false);
  const [queuedCorrections, setQueuedCorrections] =
    useState<Array<QueuedCorrection>>(Array());
  const [credentialInput, setCredentialInput] = useState(""),
    [credentialSaving, setCredentialSaving] = useState(false);
  const [credentialProviderId, setCredentialProviderId] = useState("");
  const settingsPanelId = useId();
  const historyPanelId = useId();
  const autoConnectAi = binding?.autoConnectAi !== false;
  const bindingId = recoveredBindingId || binding?.bindingId || "",
    bindingPath = binding?.path ?? "";
  const eligibleRelatedProjects = useMemo(
    () => [
      ...relatedProjects
        .filter((item) => item.id !== project.id && item.bindingId)
        .map((item) => ({ ...item, source: "system-project" as const })),
      ...linkedPaths.map((item) => ({
        ...item,
        source: "linked-path" as const,
      })),
    ],
    [project.id, relatedProjects, linkedPaths],
  );
  const additionalProjectBindingIds = useMemo(
    () =>
      eligibleRelatedProjects
        .filter((item) => selectedRelatedProjectIds.includes(item.id))
        .slice(0, MAX_AI_RELATED_PROJECTS)
        .map((item) => item.bindingId),
    [eligibleRelatedProjects, selectedRelatedProjectIds],
  );
  const actualModel = session?.actualModel || "";
  const selectedTool = tools.find(
    (item) => item.id === (session?.toolId || toolId),
  );
  const credentialProviders = selectedTool?.credential?.providers ?? Array();
  const selectedCredentialProvider =
    credentialProviders.find((item) => item.id === credentialProviderId) ??
    credentialProviders[0];
  const saveCredential = async () => {
    if (!selectedTool?.credential?.configurable || !selectedCredentialProvider)
      return;
    setCredentialSaving(true);
    setError("");
    try {
      await configureAiCliCredential(
        selectedTool.id,
        selectedCredentialProvider.id,
        credentialInput,
      );
      setCredentialInput("");
      const result = await listAiCliTools();
      setTools(result.tools);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setCredentialSaving(false);
    }
  };
  useEffect(() => {
    onObservedModel?.(project.id, session?.toolId || "", actualModel);
  }, [actualModel, onObservedModel, project.id, session?.toolId]);
  const activeSessionId = session?.id ?? "";
  const summaryMessagesRef = useRef<ChatMessage[]>([]);
  const summaryIdRef = useRef(
    createChatSessionSummaryId(`project-${project.id}`),
  );
  const summaryStartedAtRef = useRef(new Date().toISOString());
  const summaryToolNameRef = useRef("本机 AI 命令行");
  const mountedRef = useRef(true);
  const detachedRequestRef = useRef(false);
  const cancelRequestedRef = useRef(false);
  const autoConnectAttemptRef = useRef("");
  const switchAttemptRef = useRef("");
  const correctionQueueRef = useRef<Array<QueuedCorrection>>(Array());
  const correctionSequenceRef = useRef(0);

  const updateMessages = useCallback(
    (updater: ChatMessage[] | ((current: ChatMessage[]) => ChatMessage[])) => {
      setMessages((current) =>
        typeof updater === "function" ? updater(current) : updater,
      );
    },
    [],
  );
  const appendSummaryMessage = useCallback((message: ChatMessage) => {
    summaryMessagesRef.current = [...summaryMessagesRef.current, message];
  }, []);
  const finalizeSummary = useCallback(
    (reason: ChatSummaryReason, showAsPrevious = false) => {
      const summary = buildChatSessionSummary({
        id: summaryIdRef.current,
        scopeId: summaryScopeId,
        title: project.name,
        toolName: summaryToolNameRef.current,
        startedAt: summaryStartedAtRef.current,
        messages: summaryMessagesRef.current,
        reason,
      });
      if (!summary) return null;
      saveChatSessionSummary(summary);
      if (showAsPrevious)
        setSummaries(listChatSessionSummaries(summaryScopeId));
      return summary;
    },
    [project.name, summaryScopeId],
  );
  const finalizeSummaryRef = useRef(finalizeSummary);
  useEffect(() => {
    finalizeSummaryRef.current = finalizeSummary;
  }, [finalizeSummary]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const startSummarySession = useCallback(() => {
    summaryMessagesRef.current = [];
    summaryIdRef.current = createChatSessionSummaryId(`project-${project.id}`);
    summaryStartedAtRef.current = new Date().toISOString();
  }, [project.id]);

  const connect = useCallback(
    async (selectedToolId: string, selection?: LocalPathSelection) => {
      if (bindingId && !selection) {
        setConnecting(true);
        setError("");
        try {
          const created = await createAiCliSession(
            selectedToolId,
            "",
            "",
            bindingId,
            preferredModel,
            additionalProjectBindingIds,
          );
          await requireAdditionalDirectories(
            created,
            additionalProjectBindingIds.length,
          );
          if (!mountedRef.current) {
            await closeAiCliSession(created.id).catch(() => undefined);
            return;
          }
          saveStoredSession(project.id, created);
          summaryToolNameRef.current = created.toolName;
          setSession(created);
          updateMessages([
            {
              role: "assistant",
              content: `${created.toolName}${created.model ? ` / ${created.model}` : " / CLI 系统默认模型"} 已自动连接当前工程${created.additionalDirectoryCount ? `，并连接 ${created.additionalDirectoryCount} 个其他项目路径` : ""}，可以直接开始对话。`,
            },
          ]);
          setAuthorizing(false);
        } catch (reason) {
          if (isProjectBindingError(reason)) {
            setBindingNeedsReauthorization(true);
            setAuthorizing(true);
          }
          setError(reason instanceof Error ? reason.message : String(reason));
        } finally {
          setConnecting(false);
        }
        return;
      }
      const authorization = selection
        ? {
            projectId: project.id,
            selectionId: selection.selectionId ?? "",
            path: selection.path ?? "",
            expiresAt: selection.expiresAt ?? "",
          }
        : getProjectCliAuthorization(project.id);
      if (!authorization?.selectionId) {
        setAuthorizing(true);
        return;
      }
      if (bindingPath && !samePath(bindingPath, authorization.path)) {
        if (selection?.selectionId)
          await revokeLocalPath(selection.selectionId).catch(() => undefined);
        setAuthorizing(false);
        setError(
          `选择的目录不是当前工程目录。工程绑定：${bindingPath}；本次选择：${authorization.path}。如工程已移动，请先使用“定位并扫描”更新绑定。`,
        );
        return;
      }
      setConnecting(true);
      setError("");
      try {
        const created = await createAiCliSession(
          selectedToolId,
          authorization.selectionId,
          "",
          "",
          preferredModel,
          additionalProjectBindingIds,
        );
        await requireAdditionalDirectories(
          created,
          additionalProjectBindingIds.length,
        );
        if (!mountedRef.current) {
          await closeAiCliSession(created.id).catch(() => undefined);
          return;
        }
        saveStoredSession(project.id, created);
        // Upgrade a legacy short-lived authorization to a persistent Agent
        // binding after the first successful connection. This keeps older
        // imported projects from reopening the directory picker after every
        // Agent/system restart. Older Agents may not expose this endpoint;
        // that failure is intentionally non-blocking.
        if (
          (!bindingId || bindingNeedsReauthorization) &&
          authorization.selectionId &&
          authorization.path
        ) {
          try {
            const persistent = await createProjectBinding(
              authorization.selectionId,
            );
            saveProjectLocalBinding({
              projectId: project.id,
              path: authorization.path,
              bindingId: persistent.bindingId,
              autoConnectAi: true,
              verifiedAt: persistent.verifiedAt,
            });
            setRecoveredBindingId(persistent.bindingId);
            setBindingNeedsReauthorization(false);
          } catch {
            // Keep the current session usable; the next connection can retry.
          }
        }
        summaryToolNameRef.current = created.toolName;
        setSession(created);
        updateMessages([
          {
            role: "assistant",
            content: `${created.toolName}${created.model ? ` / ${created.model}` : " / CLI 系统默认模型"} 已自动连接当前工程${created.additionalDirectoryCount ? `，并连接 ${created.additionalDirectoryCount} 个其他项目路径` : ""}，可以直接开始对话。`,
          },
        ]);
        clearProjectCliAuthorization(project.id);
        await revokeLocalPath(authorization.selectionId).catch(() => undefined);
        setAuthorizing(false);
      } catch (reason) {
        clearProjectCliAuthorization(project.id);
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        setConnecting(false);
      }
    },
    [
      project.id,
      bindingId,
      bindingPath,
      bindingNeedsReauthorization,
      preferredModel,
      additionalProjectBindingIds,
      updateMessages,
    ],
  );
  useEffect(() => {
    let stopped = false;
    const stored = loadStoredSession(project.id);
    if (!stored) {
      // oxlint-disable-next-line react/set-state-in-effect -- restoration gates automatic connection until tab state has been checked.
      setRestoreChecked(true);
      return () => {
        stopped = true;
      };
    }
    void getAiCliSession(stored.sessionId)
      .then((current) => {
        if (stopped) return;
        const recovered =
          current.turnCount > stored.seenTurnCount && current.lastMessage
            ? current.lastMessage
            : null;
        summaryToolNameRef.current = current.toolName;
        setSession(current);
        setToolId(current.toolId);
        detachedRequestRef.current = current.state === "running";
        setRunning(current.state === "running");
        updateMessages([
          {
            role: "assistant",
            content: `${current.toolName} 会话已在刷新后恢复。`,
          },
          ...(recovered ? [recovered] : Array<ChatMessage>()),
        ]);
        saveStoredSession(
          project.id,
          current,
          recovered ? current.turnCount : stored.seenTurnCount,
        );
      })
      .catch(() => clearStoredSession(project.id))
      .finally(() => {
        if (!stopped) setRestoreChecked(true);
      });
    return () => {
      stopped = true;
    };
  }, [project.id, updateMessages]);
  useEffect(() => {
    let stopped = false;
    const applyTools = (detected: AiCliTool[]) => {
      if (stopped) return;
      const preferred =
          detected.find(
            (item) => item.available && item.id === preferredToolId,
          ) ?? detected.find((item) => item.available),
        authorization = getProjectCliAuthorization(project.id);
      setTools(detected);
      setToolId(preferred?.id ?? "");
      setLoading(false);
      if (
        autoConnectAi &&
        restoreChecked &&
        !session &&
        preferred &&
        bindingPath &&
        bindingPath
      ) {
        const authorizationKey = bindingId || authorization?.selectionId || "",
          attemptKey = `${project.id}:${preferred.id}:${authorizationKey}`;
        if (autoConnectAttemptRef.current !== attemptKey) {
          autoConnectAttemptRef.current = attemptKey;
          void connect(preferred.id);
        }
      }
    };
    if (availableTools === null)
      return () => {
        stopped = true;
      };
    if (availableTools !== undefined) {
      applyTools(availableTools);
      return () => {
        stopped = true;
      };
    }
    void listAiCliTools()
      .then((result) => applyTools(result.tools))
      .catch((reason) => {
        if (!stopped) {
          setError(reason instanceof Error ? reason.message : String(reason));
          setLoading(false);
        }
      });
    return () => {
      stopped = true;
    };
  }, [
    autoConnectAi,
    project.id,
    bindingId,
    bindingPath,
    preferredToolId,
    availableTools,
    connect,
    restoreChecked,
    session,
  ]);
  useEffect(() => {
    if (!running || !activeSessionId) return;
    let stopped = false,
      timer = 0;
    const poll = async () => {
      try {
        const current = await getAiCliSession(activeSessionId);
        if (!stopped) {
          setSession((value) =>
            value?.id === current.id ? { ...value, ...current } : value,
          );
          if (detachedRequestRef.current && current.state === "ready") {
            const stored = loadStoredSession(project.id);
            if (
              current.lastMessage &&
              current.turnCount > (stored?.seenTurnCount ?? -1)
            ) {
              appendSummaryMessage(current.lastMessage);
              updateMessages((value) => [
                ...value,
                current.lastMessage as ChatMessage,
              ]);
            } else
              setError(
                "刷新期间 AI CLI 任务已结束，但 Agent 未保留新的完成消息；会话仍可继续，请检查 Local Agent 日志后重试该任务。",
              );
            saveStoredSession(project.id, current);
            detachedRequestRef.current = false;
            setRunning(false);
          }
        }
      } catch {
        /* the pending message request owns final error reporting */
      }
      if (!stopped) timer = window.setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [
    activeSessionId,
    appendSummaryMessage,
    project.id,
    running,
    updateMessages,
  ]);
  useEffect(() => {
    const handleBeforeUnload = () => {
      finalizeSummaryRef.current("refresh");
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      finalizeSummaryRef.current("disconnect");
    };
  });

  const acceptDirectory = (selection: LocalPathSelection) => {
    if (!selection.selectionId || !selection.path || !selection.expiresAt)
      return;
    saveProjectCliAuthorization({
      projectId: project.id,
      selectionId: selection.selectionId,
      path: selection.path,
      expiresAt: selection.expiresAt,
    });
    void connect(toolId, selection);
  };
  const toggleRelatedProject = (relatedProjectId: string, checked: boolean) => {
    const next = checked
      ? [...new Set([...selectedRelatedProjectIds, relatedProjectId])]
      : selectedRelatedProjectIds.filter((id) => id !== relatedProjectId);
    if (next.length > MAX_AI_RELATED_PROJECTS) {
      setError(`最多连接 ${MAX_AI_RELATED_PROJECTS} 个其他项目路径。`);
      return;
    }
    setError("");
    setSelectedRelatedProjectIds(
      saveProjectAiRelatedProjectIds(project.id, next),
    );
  };
  const acceptLinkedPath = async (selection: LocalPathSelection) => {
    if (!selection.selectionId || !selection.path) {
      setError("目录授权无效，请重新选择。");
      return;
    }
    const selectionId = selection.selectionId,
      selectedPath = selection.path;
    let unpersistedBindingId = "";
    setLinkBrowserOpen(false);
    setLinkingPath(true);
    setError("");
    try {
      if (samePath(bindingPath, selectedPath))
        throw new Error("不能把当前工程目录再次链接为其他项目路径。");
      const existing = eligibleRelatedProjects.find((item) =>
        samePath(item.path, selectedPath),
      );
      if (existing) {
        toggleRelatedProject(existing.id, true);
        return;
      }
      const authorized = await createProjectBinding(selectionId);
      unpersistedBindingId = authorized.bindingId;
      const saved = saveProjectAiLinkedPath(project.id, {
        name: selection.name || authorized.displayName,
        path: selectedPath,
        bindingId: authorized.bindingId,
        verifiedAt: authorized.verifiedAt,
      });
      unpersistedBindingId = "";
      setLinkedPaths(loadProjectAiLinkedPaths(project.id));
      if (selectedRelatedProjectIds.length < MAX_AI_RELATED_PROJECTS)
        setSelectedRelatedProjectIds(
          saveProjectAiRelatedProjectIds(project.id, [
            ...selectedRelatedProjectIds,
            saved.id,
          ]),
        );
      else
        setError(
          `路径已链接但未选中；每个会话最多连接 ${MAX_AI_RELATED_PROJECTS} 个其他项目路径。`,
        );
    } catch (reason) {
      if (unpersistedBindingId)
        await revokeProjectBinding(unpersistedBindingId).catch(() => undefined);
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      await revokeLocalPath(selectionId).catch(() => undefined);
      setLinkingPath(false);
    }
  };
  const removeLinkedPath = async (item: RelatedAiProjectPath) => {
    if (item.source !== "linked-path" || running || connecting || linkingPath)
      return;
    setLinkingPath(true);
    setError("");
    try {
      await revokeProjectBinding(item.bindingId);
      deleteProjectAiLinkedPath(project.id, item.id);
      setLinkedPaths(loadProjectAiLinkedPaths(project.id));
      setSelectedRelatedProjectIds(loadProjectAiRelatedProjectIds(project.id));
    } catch (reason) {
      setError(
        `路径仍保留，Agent 授权撤销失败，请重试：${reason instanceof Error ? reason.message : String(reason)}`,
      );
    } finally {
      setLinkingPath(false);
    }
  };
  const reconnectWithRelatedProjects = async () => {
    if (!session || !bindingId || running || connecting) return;
    const previous = session;
    setConnecting(true);
    setError("");
    try {
      const created = await createAiCliSession(
        previous.toolId,
        "",
        "",
        bindingId,
        previous.model ?? preferredModel,
        additionalProjectBindingIds,
      );
      await requireAdditionalDirectories(
        created,
        additionalProjectBindingIds.length,
      );
      finalizeSummary("new-session", true);
      startSummarySession();
      summaryToolNameRef.current = created.toolName;
      saveStoredSession(project.id, created);
      setSession(created);
      updateMessages((value) => [
        ...value,
        {
          role: "assistant",
          content: `已用 ${additionalProjectBindingIds.length} 个其他项目路径新建会话；主工作目录仍是当前工程，新会话不会继承上一会话的内部上下文。`,
        },
      ]);
      setSettingsOpen(false);
      await closeAiCliSession(previous.id).catch(() => undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setConnecting(false);
    }
  };
  const addImageFiles = async (files: Array<File>) => {
    if (isReadingImages || !files.length) return;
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
        } catch (reason) {
          failures.push(
            reason instanceof Error ? reason.message : `${file.name} 读取失败`,
          );
        }
      }
      if (accepted.length) {
        setSelectedImages((current) => [...current, ...accepted]);
        setInput(
          (current) =>
            current ||
            "请分析附加图片中的工程内容，指出可核验细节、风险和不确定项。",
        );
      }
      setError(failures.length ? failures.join("；") : "");
    } finally {
      setIsReadingImages(false);
    }
  };
  const handleImageSelection = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || Array<File>());
    event.target.value = "";
    void addImageFiles(files);
  };
  const handleImageDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingImages(false);
    void addImageFiles(Array.from(event.dataTransfer.files));
  };
  // The handler intentionally follows the current attachment limits without re-registering on every render.
  // oxlint-disable react-hooks/exhaustive-deps
  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      if (!(event.target instanceof HTMLTextAreaElement)) return;
      const files = getAiImageFilesFromClipboard(event.clipboardData);
      if (!files.length) return;
      event.preventDefault();
      void addImageFiles(files);
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [selectedImages.length, isReadingImages]);
  // oxlint-enable react-hooks/exhaustive-deps
  const send = async () => {
    if (!session || (!input.trim() && !selectedImages.length)) return;
    const outgoingImages = selectedImages;
    let requestImages = outgoingImages.map((image) => ({
      mimeType: image.mimeType,
      dataUrl: image.dataUrl,
    }));
    const prompt =
      input.trim() ||
      "请分析附加图片中的工程内容，指出可核验细节、风险和不确定项。";
    setError("");
    const outgoingPrompt = running ? buildCorrectionPrompt(prompt) : prompt;
    if (/\0/.test(outgoingPrompt)) {
      setError("任务内容包含不受支持的空字符，请移除后重试。");
      return;
    }
    if (running) {
      if (correctionQueueRef.current.length >= 8) {
        setError("最多可排队 8 条修正方向，请等待当前结果后再继续。");
        return;
      }
      setInput("");
      const correction = {
        id: `correction-${Date.now()}-${(correctionSequenceRef.current += 1)}`,
        prompt,
      };
      correctionQueueRef.current = [...correctionQueueRef.current, correction];
      setQueuedCorrections(correctionQueueRef.current);
      appendSummaryMessage({ role: "user", content: prompt });
      updateMessages((value) => [
        ...value,
        {
          role: "user",
          content: prompt,
          queueId: correction.id,
          queueState: "queued",
        },
      ]);
      if (finalizeSummary("active"))
        setSummaries(listChatSessionSummaries(summaryScopeId));
      return;
    }
    setInput("");
    const userMessage: ChatMessage = {
      role: "user",
      content: prompt,
      images: outgoingImages,
    };
    cancelRequestedRef.current = false;
    detachedRequestRef.current = false;
    appendSummaryMessage(userMessage);
    updateMessages((value) => [...value, userMessage]);
    setSelectedImages(Array());
    if (finalizeSummary("active"))
      setSummaries(listChatSessionSummaries(summaryScopeId));
    setRunning(true);
    let activeSession = session,
      activePrompt = prompt;
    while (activePrompt && mountedRef.current && !cancelRequestedRef.current) {
      try {
        const result = requestImages.length
          ? await sendAiCliMessage(
              activeSession.id,
              activePrompt,
              idleTimeoutMinutes * 60_000,
              accessMode,
              requestImages,
            )
          : await sendAiCliMessage(
              activeSession.id,
              activePrompt,
              idleTimeoutMinutes * 60_000,
              accessMode,
            );
        if (!mountedRef.current) return;
        activeSession = result.session;
        saveStoredSession(project.id, result.session);
        setSession(result.session);
        appendSummaryMessage(result.message);
        updateMessages((value) => [
          ...value.map((message) =>
            message.queueState === "sending"
              ? { ...message, queueState: undefined }
              : message,
          ),
          result.message,
        ]);
        finalizeSummary("active");
        setSummaries(listChatSessionSummaries(summaryScopeId));
      } catch (reason) {
        if (!mountedRef.current) return;
        let failure = reason;
        let recovered = false;
        if (
          (reason as { code?: string })?.code === "AI_CLI_SESSION_MISSING" &&
          bindingId &&
          !cancelRequestedRef.current
        )
          try {
            const recreated = await createAiCliSession(
              activeSession.toolId,
              "",
              "",
              bindingId,
              activeSession.model ?? preferredModel,
              additionalProjectBindingIds,
            );
            await requireAdditionalDirectories(
              recreated,
              additionalProjectBindingIds.length,
            );
            const result = requestImages.length
              ? await sendAiCliMessage(
                  recreated.id,
                  activePrompt,
                  idleTimeoutMinutes * 60_000,
                  accessMode,
                  requestImages,
                )
              : await sendAiCliMessage(
                  recreated.id,
                  activePrompt,
                  idleTimeoutMinutes * 60_000,
                  accessMode,
                );
            if (!mountedRef.current) return;
            recovered = true;
            activeSession = result.session;
            summaryToolNameRef.current = recreated.toolName;
            saveStoredSession(project.id, result.session);
            setSession(result.session);
            appendSummaryMessage(result.message);
            updateMessages((value) => [
              ...value.map((message) =>
                message.queueState === "sending"
                  ? { ...message, queueState: undefined }
                  : message,
              ),
              result.message,
            ]);
            finalizeSummary("active");
            setSummaries(listChatSessionSummaries(summaryScopeId));
          } catch (retryReason) {
            failure = retryReason;
          }
        if (!recovered) {
          finalizeSummary("disconnect");
          if (!cancelRequestedRef.current)
            setError(
              failure instanceof Error ? failure.message : String(failure),
            );
          break;
        }
      }
      requestImages = Array();
      const next = correctionQueueRef.current.shift();
      setQueuedCorrections([...correctionQueueRef.current]);
      if (!next) break;
      activePrompt = buildCorrectionPrompt(next.prompt);
      updateMessages((value) =>
        value.map((message) =>
          message.queueId === next.id
            ? { ...message, queueState: "sending" }
            : message,
        ),
      );
      setSession(activeSession);
    }
    if (mountedRef.current) setRunning(false);
  };
  const cancel = async () => {
    if (!session) return;
    cancelRequestedRef.current = true;
    const cancelled = new Set(
      correctionQueueRef.current.map((item) => item.id),
    );
    correctionQueueRef.current = Array();
    setQueuedCorrections(Array());
    updateMessages((value) =>
      value.map((message) =>
        message.queueId && cancelled.has(message.queueId)
          ? { ...message, queueState: "cancelled" }
          : message,
      ),
    );
    await cancelAiCliMessage(session.id).catch(() => undefined);
    setRunning(false);
  };
  const close = async () => {
    finalizeSummary("manual", true);
    startSummarySession();
    clearStoredSession(project.id);
    if (session) await closeAiCliSession(session.id).catch(() => undefined);
    setHistoryOpen(false);
    setSettingsOpen(false);
    setSession(null);
    updateMessages([]);
  };
  useEffect(() => {
    if (
      !session ||
      !preferredToolId ||
      (session.toolId === preferredToolId &&
        (session.model ?? "") === preferredModel) ||
      running
    )
      return;
    const attemptKey = `${session.id}:${preferredToolId}:${preferredModel}`;
    if (switchAttemptRef.current === attemptKey) return;
    switchAttemptRef.current = attemptKey;
    let stopped = false;
    const previous = session;
    setConnecting(true);
    setError("");
    void createAiCliSession(
      preferredToolId,
      "",
      previous.id,
      "",
      preferredModel,
    )
      .then(async (created) => {
        if (stopped) {
          await closeAiCliSession(created.id).catch(() => undefined);
          return;
        }
        finalizeSummary("model-switch", true);
        startSummarySession();
        summaryToolNameRef.current = created.toolName;
        await closeAiCliSession(previous.id).catch(() => undefined);
        saveStoredSession(project.id, created);
        setSession(created);
        updateMessages((value) => [
          ...value,
          {
            role: "assistant",
            content: `已切换到 ${created.toolName}${created.model ? ` / ${created.model}` : " / CLI 系统默认模型"}，继续使用当前项目目录；新模型不会继承上一模型的内部上下文。`,
          },
        ]);
      })
      .catch((reason) => {
        if (!stopped)
          setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!stopped) setConnecting(false);
      });
    return () => {
      stopped = true;
    };
  }, [
    finalizeSummary,
    preferredModel,
    preferredToolId,
    project.id,
    running,
    session,
    startSummarySession,
    updateMessages,
  ]);

  return (
    <section
      aria-label="工程 AI 命令行对话"
      className="flex h-full min-h-0 flex-col rounded-xl border border-purple-500/25 bg-[#111820]"
    >
      <header
        aria-label="AI CLI 顶部会话栏"
        className="relative shrink-0 border-b border-[#30363d] bg-purple-500/[0.03] px-2 py-1"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="rounded bg-purple-500/10 p-1 text-purple-300"
            title="本机 AI 命令行对话"
          >
            <Bot size={13} />
          </span>
          <h3 className="shrink-0 text-[11px] font-semibold">AI 对话</h3>
          <span
            title={
              session
                ? `${session.toolName} · ${session.turnCount} 轮${session.constraintsPath ? ` · 规则 ${session.constraintsPath}` : ""}`
                : "尚未连接本机 AI CLI"
            }
            className={`min-w-0 truncate rounded px-1.5 py-0.5 text-[9px] ${session ? "bg-green-500/10 text-green-300" : "bg-white/5 text-gray-600"}`}
          >
            {session
              ? `${session.toolName} · ${session.turnCount}轮`
              : "未连接"}
          </span>
          {session?.constraintsPath && (
            <span
              title={`已加载规则：${session.constraintsPath}`}
              className="shrink-0 rounded bg-purple-500/10 px-1 py-0.5 text-[8px] text-purple-300"
            >
              规则<span className="sr-only"> {session.constraintsPath}</span>
            </span>
          )}
          {Boolean(session?.additionalDirectoryCount) && (
            <span
              title={`当前会话已连接 ${session?.additionalDirectoryCount} 个其他项目路径`}
              className="shrink-0 rounded bg-blue-500/10 px-1 py-0.5 text-[8px] text-blue-300"
            >
              +{session?.additionalDirectoryCount} 路径
            </span>
          )}
          <span className="min-w-0 flex-1" />
          <button
            type="button"
            title="会话摘要历史"
            aria-label="打开会话摘要历史"
            aria-expanded={historyOpen}
            aria-controls={historyPanelId}
            onClick={() => {
              setHistoryOpen((value) => !value);
              setSettingsOpen(false);
            }}
            className="relative rounded border border-[#30363d] p-1 text-gray-300 hover:border-purple-500/40 hover:text-purple-200"
          >
            <History size={12} />
            <span className="sr-only">历史 </span>
            {summaries.length > 0 && (
              <span
                aria-hidden="true"
                className="absolute -right-1 -top-1 min-w-3 rounded-full bg-purple-600 px-0.5 text-center text-[7px] leading-3 text-white"
              >
                {summaries.length}
              </span>
            )}
          </button>
          <button
            type="button"
            title="AI CLI 设置"
            aria-label="打开 AI CLI 设置"
            aria-expanded={settingsOpen}
            aria-controls={settingsPanelId}
            onClick={() => {
              setSettingsOpen((value) => !value);
              setHistoryOpen(false);
            }}
            className="rounded border border-[#30363d] p-1 text-gray-300 hover:border-purple-500/40 hover:text-purple-200"
          >
            <Settings size={12} />
          </button>
          {session && (
            <button
              type="button"
              title="关闭 CLI 会话"
              aria-label="关闭 CLI 会话"
              onClick={() => void close()}
              className="rounded border border-red-500/20 p-1 text-red-300"
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
        {historyOpen && (
          <div
            id={historyPanelId}
            role="dialog"
            aria-label="会话摘要历史"
            className="absolute right-3 top-[calc(100%+0.5rem)] z-30 flex max-h-[min(70vh,36rem)] w-[min(30rem,calc(100vw-3rem))] flex-col overflow-hidden rounded-xl border border-purple-500/30 bg-[#161b22] shadow-2xl"
          >
            <div className="flex shrink-0 items-start gap-3 border-b border-[#30363d] p-4">
              <div className="min-w-0 flex-1">
                <h4 className="text-sm font-semibold text-purple-100">
                  会话摘要
                </h4>
                <p className="mt-1 text-[10px] leading-5 text-gray-500">
                  按更新时间从新到旧排列；摘要仅保存在当前浏览器，不会上传源码或日志。
                </p>
              </div>
              <button
                type="button"
                aria-label="关闭会话摘要历史"
                onClick={() => setHistoryOpen(false)}
                className="rounded p-1 text-gray-500 hover:bg-white/5 hover:text-gray-200"
              >
                <X size={14} />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 scrollbar-thin">
              {summaries.length ? (
                summaries.map((summary, index) => (
                  <article
                    key={summary.id}
                    className="rounded-lg border border-[#30363d] bg-[#0d1117] p-3 text-xs text-gray-300"
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[9px] text-gray-600">
                      <span>#{index + 1}</span>
                      <b className="text-purple-200">{summary.toolName}</b>
                      <span>{summary.turnCount} 轮</span>
                      <span>{summaryReasonLabels[summary.reason]}</span>
                      <time dateTime={summary.updatedAt}>
                        {new Date(summary.updatedAt).toLocaleString()}
                      </time>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap leading-5">
                      {summary.summary}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setInput(
                            `请基于以下上轮会话摘要继续：\n${summary.summary}\n\n`,
                          );
                          setHistoryOpen(false);
                        }}
                        className="text-purple-300 hover:text-purple-200"
                      >
                        带摘要继续
                      </button>
                      <button
                        type="button"
                        aria-label={`删除摘要 ${index + 1}`}
                        onClick={() => {
                          deleteChatSessionSummary(summary.id);
                          setSummaries((current) =>
                            current.filter((item) => item.id !== summary.id),
                          );
                        }}
                        className="text-gray-500 hover:text-red-300"
                      >
                        删除摘要
                      </button>
                    </div>
                  </article>
                ))
              ) : (
                <p className="py-10 text-center text-xs text-gray-600">
                  当前工程还没有可恢复的会话摘要。
                </p>
              )}
            </div>
          </div>
        )}
        {settingsOpen && (
          <div
            id={settingsPanelId}
            role="dialog"
            aria-label="AI CLI 会话上下文"
            className="absolute right-3 top-[calc(100%+0.5rem)] z-30 max-h-[min(80vh,42rem)] w-[min(23rem,calc(100vw-3rem))] overflow-y-auto rounded-xl border border-purple-500/30 bg-[#161b22] p-4 shadow-2xl scrollbar-thin"
          >
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <h4 className="text-sm font-semibold text-purple-100">
                  会话上下文
                </h4>
                <p className="mt-1 text-[10px] leading-5 text-gray-500">
                  工程中心只管理当前会话使用的项目路径；AI CLI
                  工具、模型、凭据、权限和超时统一在 AI 助手中设置。
                </p>
              </div>
              <button
                type="button"
                aria-label="关闭 AI CLI 设置"
                onClick={() => setSettingsOpen(false)}
                className="rounded p-1 text-gray-500 hover:bg-white/5 hover:text-gray-200"
              >
                <X size={14} />
              </button>
            </div>
            <div className="mt-3 space-y-3">
              <button
                type="button"
                onClick={onOpenAiSettings}
                className="block rounded border border-purple-500/30 bg-purple-500/5 px-3 py-2 text-center text-[10px] text-purple-200 hover:bg-purple-500/10"
              >
                前往 AI 助手设置
              </button>
              <div className="rounded-lg border border-[#30363d] bg-[#0d1117] px-3 py-2">
                <span className="block text-[9px] text-gray-600">
                  当前生效模型
                </span>
                <b
                  aria-label="当前 AI 模型"
                  className="mt-1 block truncate text-xs text-gray-200"
                  title={
                    session?.actualModel ||
                    session?.model ||
                    preferredModel ||
                    selectedTool?.configuredModel ||
                    "CLI 系统默认（具体版本由账户或本机配置决定）"
                  }
                >
                  {session?.actualModel ||
                    session?.model ||
                    preferredModel ||
                    selectedTool?.configuredModel ||
                    "CLI 系统默认（尚未获得实际模型证据）"}
                </b>
                {session?.actualModel && (
                  <small className="mt-1 block text-[8px] text-green-300">
                    已由最近一次 CLI 运行验证
                  </small>
                )}
              </div>
              <section
                hidden
                aria-label="AI CLI 认证"
                className="rounded-lg border border-[#30363d] bg-[#0d1117] p-3"
              >
                <div className="mb-2">
                  <b className="block text-[10px] text-gray-300">
                    {selectedTool?.id === "opencode"
                      ? "OpenCode 内置供应商"
                      : "CLI 供应商认证"}
                  </b>
                  <p className="mt-1 text-[8px] leading-4 text-gray-600">
                    {selectedTool?.id === "opencode"
                      ? "先选择 OpenCode 已内置的供应商，再填写该供应商的 API Key。各供应商凭据互相独立。"
                      : "选择供应商后填写对应 API Key。"}
                  </p>
                </div>
                <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[9px]">
                  <span className="text-gray-600">认证状态</span>
                  <b className="truncate text-gray-300">
                    {selectedTool?.credential?.state === "configured"
                      ? selectedTool.credential.source
                      : "未能验证 CLI 登录"}
                  </b>
                  <span className="text-gray-600">账号</span>
                  <span className="text-gray-400">
                    {selectedTool?.credential?.account || "CLI 未安全暴露"}
                  </span>
                </div>
                {credentialProviders.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {credentialProviders.map((provider) => (
                      <div
                        key={provider.id}
                        className="grid grid-cols-[5rem_1fr] gap-2 text-[8px]"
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
                          title={provider.source}
                        >
                          {provider.state === "configured"
                            ? `已配置 · ${provider.fingerprint}`
                            : "未配置"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {selectedTool?.credential?.configurable &&
                  selectedCredentialProvider && (
                    <div className="mt-3 grid grid-cols-[7rem_1fr_auto] gap-2">
                      <select
                        aria-label="AI CLI 凭据供应商"
                        value={selectedCredentialProvider.id}
                        onChange={(event) => {
                          setCredentialProviderId(event.target.value);
                          setCredentialInput("");
                        }}
                        className="field text-xs"
                      >
                        {credentialProviders.map((provider) => (
                          <option key={provider.id} value={provider.id}>
                            {provider.name}
                          </option>
                        ))}
                      </select>
                      <input
                        type="password"
                        autoComplete="off"
                        aria-label="AI CLI API Key"
                        value={credentialInput}
                        onChange={(event) =>
                          setCredentialInput(event.target.value)
                        }
                        maxLength={4096}
                        placeholder={`输入 ${selectedCredentialProvider.name} API Key`}
                        className="field min-w-0 text-xs"
                      />
                      <button
                        type="button"
                        disabled={credentialSaving || running}
                        onClick={() => void saveCredential()}
                        className="rounded border border-purple-500/30 px-2 text-[10px] text-purple-300 disabled:opacity-40"
                      >
                        {credentialSaving
                          ? "应用中…"
                          : credentialInput
                            ? "应用"
                            : "清除"}
                      </button>
                    </div>
                  )}
                <p className="mt-2 text-[8px] leading-4 text-yellow-300/70">
                  密码与完整 Key 永不回显；此处输入仅保存在 Local Agent
                  内存，Agent 重启后清除。已有 CLI 登录凭据仍由对应 CLI 管理。
                </p>
              </section>
              <section
                aria-label="其他项目路径"
                className="rounded-lg border border-[#30363d] bg-[#0d1117] p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <b className="block text-[10px] text-gray-300">
                      其他项目路径
                    </b>
                    <p className="mt-1 text-[9px] leading-4 text-gray-600">
                      可选系统项目或直接链接本地目录；最多{" "}
                      {MAX_AI_RELATED_PROJECTS} 个，主工作目录不变。
                    </p>
                  </div>
                  <span className="shrink-0 text-[9px] text-blue-300">
                    当前会话 {session?.additionalDirectoryCount ?? 0} 个
                  </span>
                </div>
                <div className="mt-2 max-h-36 space-y-1 overflow-y-auto scrollbar-thin">
                  {eligibleRelatedProjects.map((item) => (
                    <label
                      key={item.id}
                      className="flex items-start gap-2 rounded border border-[#30363d]/70 px-2 py-1.5 text-[10px] hover:bg-white/[0.03]"
                    >
                      <input
                        type="checkbox"
                        aria-label={`${item.name} ${item.source === "linked-path" ? "本地路径" : "系统项目"}`}
                        checked={selectedRelatedProjectIds.includes(item.id)}
                        disabled={running || connecting || linkingPath}
                        onChange={(event) =>
                          toggleRelatedProject(item.id, event.target.checked)
                        }
                        className="mt-0.5"
                      />
                      <span className="min-w-0 flex-1">
                        <b className="block truncate text-gray-300">
                          {item.name}
                          <small className="ml-1 font-normal text-gray-600">
                            {item.source === "linked-path"
                              ? "本地路径"
                              : "系统项目"}
                          </small>
                        </b>
                        <small
                          title={item.path}
                          className="block truncate text-[8px] text-gray-600"
                        >
                          {item.path}
                        </small>
                      </span>
                      {item.source === "linked-path" && (
                        <button
                          type="button"
                          title={`移除本地路径 ${item.name}`}
                          aria-label={`移除本地路径 ${item.name}`}
                          disabled={running || connecting || linkingPath}
                          onClick={(event) => {
                            event.preventDefault();
                            void removeLinkedPath(item);
                          }}
                          className="mt-0.5 shrink-0 text-gray-600 hover:text-red-300 disabled:opacity-40"
                        >
                          <Unlink size={11} />
                        </button>
                      )}
                    </label>
                  ))}
                  {!eligibleRelatedProjects.length && (
                    <p className="py-2 text-center text-[9px] leading-4 text-gray-600">
                      暂无路径；可直接选择任意本地项目目录，无需先在系统中建档。
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setLinkBrowserOpen((value) => !value)}
                  disabled={running || connecting || linkingPath}
                  className="mt-2 flex w-full items-center justify-center gap-1 rounded border border-[#30363d] px-2 py-1.5 text-[10px] text-gray-300 disabled:opacity-40"
                >
                  <FolderPlus size={11} />
                  {linkingPath
                    ? "正在建立目录授权…"
                    : linkBrowserOpen
                      ? "收起目录选择"
                      : "链接未建档的本地项目"}
                </button>
                {linkBrowserOpen && (
                  <LocalDirectoryBrowser
                    onSelect={(selection) => void acceptLinkedPath(selection)}
                    onCancel={() => setLinkBrowserOpen(false)}
                  />
                )}
                <button
                  type="button"
                  onClick={() => void reconnectWithRelatedProjects()}
                  disabled={!session || !bindingId || running || connecting}
                  className="mt-2 w-full rounded border border-blue-500/30 px-2 py-1.5 text-[10px] text-blue-300 disabled:opacity-40"
                >
                  {connecting
                    ? "正在重连…"
                    : `应用并新建会话（${additionalProjectBindingIds.length}）`}
                </button>
                <p className="mt-2 text-[8px] leading-4 text-yellow-300/70">
                  本地路径授权仅保存在本机，目录不可访问或被替换时会明确报错并要求重新链接；只读和工程可写模式受这些目录边界约束。
                </p>
              </section>
              <div hidden>
                <label className="block text-[10px] text-gray-400">
                  执行权限
                  <select
                    aria-label="AI CLI 工程权限"
                    value={accessMode}
                    disabled={running}
                    onChange={(event) => {
                      const value = event.target.value as AiCliAccessMode;
                      setAccessMode(value);
                      saveAiCliAccessMode(value);
                    }}
                    className="field mt-1 text-xs disabled:opacity-50"
                  >
                    <option value="elevated">完整本机权限（含 .git）</option>
                    <option value="workspace-write">仅当前工程可写</option>
                    <option value="read-only">只读分析</option>
                  </select>
                </label>
                <p className="text-[10px] leading-5 text-yellow-300/80">
                  默认使用完整本机权限（含 .git
                  和工程外路径）；可随时降为当前工程可写或只读。
                </p>
                <label
                  className="block text-[10px] text-gray-400"
                  title="CLI 有 stdout 或 stderr 输出时会自动重新计时"
                >
                  无输出超时
                  <span className="mt-1 flex items-center gap-2">
                    <input
                      aria-label="AI CLI 无输出超时（分钟）"
                      type="number"
                      min={AI_CLI_IDLE_TIMEOUT_MINUTES.min}
                      max={AI_CLI_IDLE_TIMEOUT_MINUTES.max}
                      step={1}
                      value={idleTimeoutMinutes}
                      disabled={running}
                      onChange={(event) => {
                        const value = Number(event.target.value);
                        if (
                          !Number.isInteger(value) ||
                          value < AI_CLI_IDLE_TIMEOUT_MINUTES.min ||
                          value > AI_CLI_IDLE_TIMEOUT_MINUTES.max
                        )
                          return;
                        setIdleTimeoutMinutes(value);
                        saveAiCliIdleTimeoutMinutes(value);
                      }}
                      className="field w-24 text-xs disabled:opacity-50"
                    />
                    <span className="text-xs text-gray-500">分钟</span>
                  </span>
                </label>
                <p className="text-[9px] leading-4 text-gray-600">
                  检测到 stdout 或 stderr
                  输出时重新计时；设置会保存在当前浏览器中。
                </p>
                <button
                  type="button"
                  disabled={running || connecting}
                  onClick={() => {
                    clearAiCliPreferences();
                    setToolId("");
                    setAccessMode("elevated");
                    setIdleTimeoutMinutes(AI_CLI_IDLE_TIMEOUT_MINUTES.default);
                    setSettingsOpen(false);
                  }}
                  className="w-full rounded border border-red-500/30 px-2 py-1.5 text-[10px] text-red-300 hover:bg-red-500/10 disabled:opacity-40"
                >
                  删除 AI CLI 本地配置（含 Codex 模型选择）
                </button>
              </div>
            </div>
          </div>
        )}
      </header>
      {!session ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loading || connecting ? (
            <p className="flex h-full min-h-72 items-center justify-center gap-2 text-xs text-purple-300">
              <Loader2 size={14} className="animate-spin" />
              {loading
                ? "正在检测本机 AI…"
                : "正在连接当前工程，最长等待 20 秒…"}
            </p>
          ) : (
            <>
              <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
                {preferredToolId ? (
                  <div className="rounded-lg border border-[#30363d] bg-[#0d1117] px-3 py-2 text-xs text-gray-400">
                    <span className="text-[9px] text-gray-600">当前模型</span>
                    <b className="mt-1 block text-gray-200">
                      {tools.find((tool) => tool.id === toolId)?.name ??
                        "未检测到可用模型"}
                    </b>
                  </div>
                ) : (
                  <label className="text-xs text-gray-400">
                    命令行工具
                    <select
                      aria-label="命令行 AI 工具"
                      value={toolId}
                      onChange={(event) => setToolId(event.target.value)}
                      className="field mt-1"
                    >
                      <option value="">请选择可用工具</option>
                      {tools.map((tool) => (
                        <option
                          key={tool.id}
                          value={tool.id}
                          disabled={!tool.available}
                        >
                          {tool.name}
                          {tool.available
                            ? ` · ${tool.version}`
                            : " · 未检测到"}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              {!bindingPath && (
                <p className="mt-3 text-xs text-yellow-300">
                  当前工程未绑定本机目录，请先“定位并扫描”。
                </p>
              )}
              {!tools.some((item) => item.available) && (
                <p className="mt-3 text-xs text-yellow-300">
                  未检测到受支持的本机 AI 命令行工具。
                </p>
              )}
              {!authorizing && bindingPath && toolId && (
                <button
                  type="button"
                  onClick={() => void connect(toolId)}
                  className="mt-4 rounded-lg bg-purple-600 px-4 py-2 text-xs font-medium text-white hover:bg-purple-500"
                >
                  连接项目目录
                </button>
              )}
              {authorizing && (
                <div className="mt-4">
                  <p className="mb-2 text-xs text-yellow-300">
                    首次连接或 Agent
                    重启后需要确认一次项目目录；后续切换模型不再重复选择。
                  </p>
                  <LocalDirectoryBrowser
                    initialBindingId={
                      bindingNeedsReauthorization
                        ? undefined
                        : bindingId || undefined
                    }
                    onSelect={acceptDirectory}
                    onCancel={() => setAuthorizing(false)}
                  />
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            {messages.map((message, index) => (
              <div
                key={message.queueId ?? index}
                className={`max-w-[88%] rounded-lg px-3 py-2 text-xs leading-5 ${message.role === "user" ? "ml-auto bg-blue-600 text-white" : "border border-[#30363d] bg-[#0d1117] text-gray-300"}`}
              >
                {message.role === "assistant" ? (
                  <StructuredMarkdown content={message.content} />
                ) : (
                  <>
                    <p className="whitespace-pre-wrap">{message.content}</p>
                    {message.queueState && (
                      <small className="mt-1 block text-[9px] text-blue-100/75">
                        {message.queueState === "queued"
                          ? "修正方向已排队，不会暂停当前任务"
                          : message.queueState === "sending"
                            ? "正在同一会话中应用修正方向"
                            : "已随停止操作取消"}
                      </small>
                    )}
                  </>
                )}
              </div>
            ))}
            {running && (
              <div
                aria-live="polite"
                className="rounded-lg border border-purple-500/20 bg-purple-500/5 px-3 py-2 text-xs text-purple-300"
              >
                <div className="flex items-center gap-2">
                  <Loader2 size={13} className="animate-spin" />
                  <b className="font-medium">
                    {session.activity?.phase ?? "请求已发送，等待 AI 首个输出"}
                  </b>
                  <small className="ml-auto text-[10px] text-gray-500">
                    {session.activity?.lastOutputAt
                      ? `最近活动 ${new Date(session.activity.lastOutputAt).toLocaleTimeString()}`
                      : "当前任务持续运行"}
                  </small>
                </div>
                {session.activity?.preview && (
                  <div
                    aria-label="AI 实时输出"
                    className="mt-3 border-t border-purple-500/15 pt-3"
                  >
                    <StructuredMarkdown
                      content={session.activity.preview}
                      live
                    />
                  </div>
                )}
                {queuedCorrections.length > 0 && (
                  <p className="mt-2 text-[10px] text-blue-200">
                    已排队 {queuedCorrections.length}{" "}
                    条修正方向，将在当前轮结束后自动执行。
                  </p>
                )}
              </div>
            )}
          </div>
          <div className="flex shrink-0 gap-2 border-t border-[#30363d] p-3">
            <textarea
              aria-label="发送给命令行 AI"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key !== "Enter" ||
                  event.shiftKey ||
                  event.nativeEvent.isComposing
                )
                  return;
                event.preventDefault();
                void send();
              }}
              placeholder={
                running
                  ? "当前任务继续运行；输入修正方向并发送，将自动排队"
                  : "直接输入问题，例如：分析这个工程的启动流程"
              }
              className="field min-h-20 flex-1 resize-y"
            />
            <button
              aria-label={running ? "发送修正方向" : "发送给命令行 AI"}
              onClick={() => void send()}
              disabled={!input.trim()}
              className="rounded-lg bg-purple-600 px-4 text-white disabled:opacity-40"
            >
              <Send size={15} />
            </button>
            {running && (
              <button
                aria-label="停止当前 AI 任务"
                onClick={() => void cancel()}
                className="rounded-lg border border-red-500/30 px-4 text-red-300"
              >
                <Square size={15} />
              </button>
            )}
          </div>
        </>
      )}
      <div
        className={`flex shrink-0 flex-wrap items-center gap-2 border-t border-[#30363d] p-2 ${isDraggingImages ? "bg-blue-500/10 ring-1 ring-blue-500/70" : "bg-[#0d1117]"}`}
        onDragEnter={(event) => {
          if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            setIsDraggingImages(true);
          }
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
          }
        }}
        onDragLeave={() => setIsDraggingImages(false)}
        onDrop={handleImageDrop}
      >
        <input
          ref={imageInputRef}
          type="file"
          accept={AI_IMAGE_ACCEPT}
          multiple
          onChange={handleImageSelection}
          className="hidden"
          aria-label="选择工程图片"
        />
        {selectedImages.map((image) => (
          <div
            key={image.id}
            className="relative h-12 w-12 overflow-hidden rounded border border-[#30363d]"
          >
            <img
              src={image.dataUrl}
              alt={image.name}
              className="h-full w-full object-contain"
            />
            <button
              type="button"
              aria-label={`移除工程图片 ${image.name}`}
              onClick={() =>
                setSelectedImages((current) =>
                  current.filter((item) => item.id !== image.id),
                )
              }
              className="absolute right-0 top-0 rounded bg-black/70 p-0.5 text-gray-300"
            >
              <X size={10} />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => imageInputRef.current?.click()}
          disabled={
            running ||
            isReadingImages ||
            selectedImages.length >= AI_IMAGE_MAX_COUNT
          }
          className="flex items-center gap-1 rounded border border-[#30363d] px-2 py-1.5 text-[10px] text-gray-400 hover:text-white disabled:opacity-40"
        >
          <ImagePlus size={13} />
          图片
        </button>
        <span className="text-[9px] text-gray-600">
          支持选择、粘贴或拖入；单张 5 MiB，合计 12 MiB
        </span>
      </div>
      {error && (
        <p className="border-t border-red-500/20 bg-red-500/5 p-3 text-xs text-red-300">
          {error}
        </p>
      )}
    </section>
  );
}
