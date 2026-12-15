import { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  BadgeCheck,
  BookOpen,
  Bot,
  Boxes,
  Download,
  FileUp,
  FolderOpen,
  FolderSearch,
  MonitorCog,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  Trash2,
} from "lucide-react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { getAgentStatus, hasAgentCapability } from "../services/agentClient";
import {
  deleteEngineeringProject,
  listEngineeringProjects,
  saveEngineeringProject,
  updateEngineeringProject,
} from "../services/productStorage";
import {
  createEngineeringProject,
  type EngineeringProject,
  type ProjectEnvironmentRequirement,
  type ProjectFeature,
} from "../types/product";
import {
  createEnvironmentRequirement,
  createProjectFeature,
} from "../services/projectModel";
import {
  revokeLocalPath,
  selectLocalDirectory,
  type LocalPathSelection,
} from "../services/localFiles";
import {
  createProjectBinding,
  revokeProjectBinding,
  scanBoundProject,
  scanSelectedProject,
  type ProjectScanMode,
  type ProjectScanResult,
} from "../services/projectScan";
import {
  deleteProjectLocalBinding,
  getProjectLocalBinding,
  saveProjectLocalBinding,
} from "../services/projectLocalBindings";
import {
  createEngineeringProjectArchive,
  ENGINEERING_PROJECT_ARCHIVE_MAX_BYTES,
  parseEngineeringProjectArchive,
} from "../features/project/engineeringProjectArchive";
import { downloadBrowserText } from "../services/browserDownload";
import {
  getConstraintHubStatus,
  type ConstraintHubStatus,
} from "../services/constraintHub";
import { createPortableConstraintIntent } from "../features/project/constraintIntegrationIntent";
import {
  createProjectDirectory,
  rollbackProjectDirectory,
} from "../services/projectDirectory";
import { openProjectPath } from "../services/projectPath";
import {
  installProjectConstraints,
  type ConstraintInstallMode,
  rollbackProjectConstraints,
  type ProjectConstraintInstallation,
} from "../services/projectConstraints";
import LocalDirectoryBrowser from "../components/LocalDirectoryBrowser";
import ProjectCliChat, {
  type RelatedAiProjectPath,
} from "../features/project/ProjectCliChat";
import {
  clearProjectCliAuthorization,
  closeStoredProjectCliSession,
  saveProjectCliAuthorization,
} from "../services/projectCliAuthorization";
import EngineeringWorkspaceChrome, {
  type EngineeringWorkspaceView,
} from "../features/project/EngineeringWorkspaceChrome";
import ProjectAutomationPanel from "../features/project/ProjectAutomationPanel";
import { listAiCliTools, type AiCliTool } from "../services/aiCli";
import {
  loadAiCliModel,
  loadAiCliToolId,
  saveAiCliToolId,
} from "../services/aiCliPreferences";
import ProjectConstraintInstallPrompt from "../features/project/ProjectConstraintInstallPrompt";

type AgentState = "checking" | "ready" | "offline" | "incompatible";
const WORKSPACE_STATE_KEY = "embedkit.engineering-workspace.v1";
const isProjectBindingFailure = (reason: unknown) => {
  if (!(reason instanceof Error)) return false;
  const code = String((reason as Error & { code?: string }).code ?? "");
  return [
    "PROJECT_BINDING_MISSING",
    "PROJECT_BINDING_UNAVAILABLE",
    "PROJECT_BINDING_CHANGED",
  ].some((candidate) => code === candidate || reason.message.includes(candidate));
};
const readWorkspaceState = () => {
  try {
    const value = JSON.parse(
      localStorage.getItem(WORKSPACE_STATE_KEY) || "null",
    ) as {
      version?: number;
      openProjectIds?: unknown;
      activeProjectId?: unknown;
      view?: unknown;
    } | null;
    const views = new Set<EngineeringWorkspaceView>([
      "overview",
      "structure",
      "assistant",
      "automation",
      "management",
      "details",
    ]);
    return value?.version === 1
      ? {
          openProjectIds: Array.isArray(value.openProjectIds)
            ? value.openProjectIds
                .filter((id): id is string => typeof id === "string")
                .slice(0, 8)
            : [],
          activeProjectId:
            typeof value.activeProjectId === "string"
              ? value.activeProjectId
              : "",
          view:
            typeof value.view === "string" &&
            views.has(value.view as EngineeringWorkspaceView)
              ? (value.view as EngineeringWorkspaceView)
              : "assistant",
        }
      : {
          openProjectIds: [],
          activeProjectId: "",
          view: "assistant" as EngineeringWorkspaceView,
        };
  } catch {
    return {
      openProjectIds: [],
      activeProjectId: "",
      view: "assistant" as EngineeringWorkspaceView,
    };
  }
};
const formatSize = (value: number) =>
  value < 1024
    ? `${value} B`
    : value < 1024 * 1024
      ? `${(value / 1024).toFixed(1)} KiB`
      : `${(value / 1024 / 1024).toFixed(1)} MiB`;
const relatedAiProjectPaths = (
  projects: Array<EngineeringProject>,
  currentProjectId: string,
): Array<RelatedAiProjectPath> =>
  projects.flatMap((item) => {
    if (item.id === currentProjectId) return Array<RelatedAiProjectPath>();
    const localBinding = getProjectLocalBinding(item.id);
    return localBinding?.bindingId
      ? [
          {
            id: item.id,
            name: item.name,
            path: localBinding.path,
            bindingId: localBinding.bindingId,
          },
        ]
      : Array<RelatedAiProjectPath>();
  });
const displayProjectPath = (parent: string, name: string) =>
  `${parent}${/[\\/]$/.test(parent) ? "" : parent.includes("\\") ? "\\" : "/"}${name}`;
const clearLegacyScanResults = ({
  recognition: _recognition,
  scanMetadata: _scanMetadata,
  designAnalyses: _designAnalyses,
  ...project
}: EngineeringProject) => project;
const hasRicherExistingInventory = (
  existing: EngineeringProject["inventory"],
  incoming: ProjectScanResult["inventory"],
) => {
  if (!existing || !incoming.truncated) return false;
  if (!existing.truncated) return true;
  const coversAtLeastAsMuch =
    existing.fileCount >= incoming.fileCount &&
    existing.directoryCount >= incoming.directoryCount;
  return (
    coversAtLeastAsMuch &&
    (existing.fileCount > incoming.fileCount ||
      existing.directoryCount > incoming.directoryCount ||
      existing.entries.length > incoming.entries.length)
  );
};

export default function EngineeringProjectsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requestedProjectId = searchParams.get("projectId") ?? "";
  const [projects, setProjects] = useState<EngineeringProject[]>([]),
    [selectedId, setSelectedId] = useState(""),
    [openProjectIds, setOpenProjectIds] = useState<string[]>([]),
    [workspaceReady, setWorkspaceReady] = useState(false),
    [message, setMessage] = useState("");
  const [projectSearch, setProjectSearch] = useState("");
  const [tab, setTab] = useState<EngineeringWorkspaceView>("assistant"),
    [agentState, setAgentState] = useState<AgentState>("checking"),
    [scanning, setScanning] = useState(false),
    [workspaceOverlayOpen, setWorkspaceOverlayOpen] = useState(false);
  const [aiTools, setAiTools] = useState<AiCliTool[] | null>(null),
    [aiToolId, setAiToolId] = useState(""),
    [aiModel, setAiModel] = useState("");
  const [observedModels, setObservedModels] = useState<
    Record<string, { toolId: string; model: string }>
  >({});
  const recordObservedModel = useCallback(
    (projectId: string, toolId: string, model: string) => {
      setObservedModels((current) =>
        current[projectId]?.toolId === toolId &&
        current[projectId]?.model === model
          ? current
          : { ...current, [projectId]: { toolId, model } },
      );
    },
    [],
  );
  const [, setAiToolsLoading] = useState(true);
  const [canCreateLocalProject, setCanCreateLocalProject] = useState(false),
    [showCreate, setShowCreate] = useState(false),
    [projectName, setProjectName] = useState(""),
    [creating, setCreating] = useState(false);
  const [canBrowseDirectories, setCanBrowseDirectories] = useState(false),
    [canUseSystemPicker, setCanUseSystemPicker] = useState(false),
    [showDirectoryBrowser, setShowDirectoryBrowser] = useState(false),
    [projectParent, setProjectParent] = useState<LocalPathSelection | null>(
      null,
    );
  const [showImportBrowser, setShowImportBrowser] = useState(false),
    [importTarget, setImportTarget] = useState<EngineeringProject | null>(null);
  const [relocation, setRelocation] = useState<{
    selection: LocalPathSelection;
    target: EngineeringProject;
  } | null>(null);
  const [pendingProjectAction, setPendingProjectAction] = useState<
    "create" | "import" | null
  >(null);
  const [canInstallConstraints, setCanInstallConstraints] = useState(false);
  const [bindingSupported, setBindingSupported] = useState(false);
  const [inspectionSupported, setInspectionSupported] = useState(false);
  const [workflowControlSupported, setWorkflowControlSupported] =
    useState(false);
  const [calendarSupported, setCalendarSupported] = useState(false);
  const [prepareConstraints, setPrepareConstraints] = useState(true),
    [constraintStatus, setConstraintStatus] =
      useState<ConstraintHubStatus | null>(null),
    [constraintStatusState, setConstraintStatusState] = useState<
      "checking" | "ready" | "unavailable"
    >("checking");
  const prepareConstraintsRef = useRef(prepareConstraints);
  const constraintModeRef = useRef<ConstraintInstallMode>('embedded');
  // Directory inventory is loaded from the project archive until the user requests a scan.
  const startupProjectIds = useRef<string[]>([]);
  const refreshedBindings = useRef(new Set<string>());
  const [startupScanStatus, setStartupScanStatus] = useState<
    Record<string, string>
  >({});
  const project =
    projects.find((item) => item.id === selectedId) ??
    (!workspaceReady ? (projects[0] ?? null) : null);
  const binding = project ? getProjectLocalBinding(project.id) : null;

  useEffect(() => {
    let stopped = false;
    void listEngineeringProjects()
      .then((loaded) => {
        if (stopped) return;
        const saved = readWorkspaceState(),
          validOpen = saved.openProjectIds.filter((id) =>
            loaded.some((item) => item.id === id),
          );
        const requestedId = loaded.some(
          (item) => item.id === requestedProjectId,
        )
          ? requestedProjectId
          : "";
        const activeId =
          requestedId ||
          (loaded.some((item) => item.id === saved.activeProjectId)
            ? saved.activeProjectId
            : (validOpen[0] ?? loaded[0]?.id ?? ""));
        setProjects(loaded);
        setSelectedId(activeId);
        setOpenProjectIds(
          activeId
            ? [
                ...new Set([
                  ...(validOpen.length ? validOpen : [activeId]),
                  activeId,
                ]),
              ].slice(0, 8)
            : [],
        );
        setTab(requestedId ? "assistant" : saved.view);
        setWorkspaceReady(true);
      })
      .catch((reason) =>
        setMessage(
          `加载失败：${reason instanceof Error ? reason.message : String(reason)}`,
        ),
      );
    void getAgentStatus()
      .then(async (status) => {
        if (stopped) return;
        setAgentState(
          hasAgentCapability(status, "project-scan") ? "ready" : "incompatible",
        );
        setCanCreateLocalProject(hasAgentCapability(status, "project-create"));
        setCanInstallConstraints(
          hasAgentCapability(status, "project-constraint-install"),
        );
        setCanBrowseDirectories(
          hasAgentCapability(status, "local-directory-browser"),
        );
        setCanUseSystemPicker(hasAgentCapability(status, "local-picker"));
        setBindingSupported(hasAgentCapability(status, "project-binding"));
        setInspectionSupported(
          hasAgentCapability(status, "project-inspections-v1"),
        );
        setWorkflowControlSupported(
          hasAgentCapability(status, "project-inspection-workflow-control-v1"),
        );
        setCalendarSupported(
          hasAgentCapability(status, "project-inspection-calendar-v1"),
        );
        if (hasAgentCapability(status, "ai-cli")) {
          try {
            const result = await listAiCliTools();
            if (!stopped) {
              const preferredToolId = loadAiCliToolId(),
                nextToolId =
                  result.tools.find(
                    (item) => item.available && item.id === preferredToolId,
                  )?.id ??
                  result.tools.find((item) => item.available)?.id ??
                  "";
              setAiTools(result.tools);
              setAiToolId(saveAiCliToolId(nextToolId));
              setAiModel(nextToolId ? loadAiCliModel(nextToolId) : "");
              setAiToolsLoading(false);
            }
          } catch (reason) {
            if (!stopped) {
              setAiTools((current) => current ?? []);
              setAiToolsLoading(false);
              setMessage(
                `AI 模型检测失败，已保留上次成功结果：${reason instanceof Error ? reason.message : String(reason)}`,
              );
            }
          }
        } else {
          setAiTools((current) => current ?? []);
          setAiToolsLoading(false);
        }
        if (
          !hasAgentCapability(status, "constraint-hub-readonly-diagnostics")
        ) {
          setConstraintStatusState("unavailable");
          return;
        }
        try {
          const value = await getConstraintHubStatus();
          if (!stopped) {
            setConstraintStatus(value);
            setConstraintStatusState("ready");
          }
        } catch {
          if (!stopped) setConstraintStatusState("unavailable");
        }
      })
      .catch(() => {
        if (!stopped) {
          setAgentState("offline");
          setCanCreateLocalProject(false);
          setCanInstallConstraints(false);
          setCanBrowseDirectories(false);
          setCanUseSystemPicker(false);
          setBindingSupported(false);
          setAiTools((current) => current ?? []);
          setAiToolsLoading(false);
          setConstraintStatusState("unavailable");
          setMessage(
            "Local Agent 暂时不可用；已保留上次成功检测到的 AI 工具和模型选择",
          );
        }
      });
    return () => {
      stopped = true;
    };
  }, [requestedProjectId]);
  useEffect(() => {
    // Loading a project must not rescan its bound directory. Scanning is explicit via import, relocate, or rescan.
    return;
    if (!workspaceReady || agentState !== "ready" || !bindingSupported) return;
    let stopped = false;
    const setStatus = (id: string, status: string) =>
      setStartupScanStatus((all) => ({ ...all, [id]: status }));
    const refresh = async () => {
      for (const id of startupProjectIds.current) {
        if (stopped) return;
        const bindingId = getProjectLocalBinding(id)?.bindingId;
        const refreshKey = `${id}:${bindingId}`;
        if (!bindingId || refreshedBindings.current.has(refreshKey)) continue;
        setStatus(id, "正在自动更新目录清单…");
        try {
          const scan = await scanBoundProject(bindingId, "standard");
          if (stopped) return;
          const saved = await updateEngineeringProject(id, (current) => {
            if (stopped || getProjectLocalBinding(id)?.bindingId !== bindingId)
              return;
            if (
              (current.inventory?.scannedAt ?? "") > scan.inventory.scannedAt ||
              hasRicherExistingInventory(current.inventory, scan.inventory)
            )
              return;
            return {
              ...current,
              source: { kind: "local-directory", displayName: scan.rootName },
              pathStatus: "available",
              inventory: scan.inventory,
              artifacts: scan.artifacts,
            };
          });
          if (stopped) return;
          if (getProjectLocalBinding(id)?.bindingId !== bindingId) {
            setStatus(id, "");
            continue;
          }
          if (saved)
            setProjects((all) =>
              all.map((current) =>
                current.id === id &&
                (current.inventory?.scannedAt ?? "") <= scan.inventory.scannedAt
                  ? {
                      ...current,
                      source: saved.source,
                      pathStatus: saved.pathStatus,
                      inventory: saved.inventory,
                      artifacts: saved.artifacts,
                    }
                  : current,
              ),
            );
          setStatus(id, saved ? "目录清单已自动更新" : "已保留现有目录清单");
        } catch (reason) {
          if (stopped) return;
          setStatus(
            id,
            getProjectLocalBinding(id)?.bindingId === bindingId
              ? `目录清单自动更新失败：${reason instanceof Error ? reason.message : String(reason)}。已保留上次结果，可手动重试。`
              : "",
          );
        }
        refreshedBindings.current.add(refreshKey);
      }
    };
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [workspaceReady, agentState, bindingSupported]);
  useEffect(() => {
    if (workspaceReady)
      localStorage.setItem(
        WORKSPACE_STATE_KEY,
        JSON.stringify({
          version: 1,
          openProjectIds: openProjectIds.slice(0, 8),
          activeProjectId: selectedId,
          view: tab,
        }),
      );
  }, [workspaceReady, openProjectIds, selectedId, tab]);
  const commit = async (next: EngineeringProject, success = "已保存") => {
    try {
      await saveEngineeringProject(next);
      setProjects((all) =>
        all.some((item) => item.id === next.id)
          ? all.map((item) => (item.id === next.id ? next : item))
          : [next, ...all],
      );
      setMessage(success);
      return true;
    } catch (reason) {
      setMessage(
        `保存失败：${reason instanceof Error ? reason.message : String(reason)}`,
      );
      return false;
    }
  };
  const updateProject = (patch: Partial<EngineeringProject>) => {
    if (project)
      void commit({
        ...project,
        ...patch,
        updatedAt: new Date().toISOString(),
      });
  };
  const openWorkspaceOverlay = (view: EngineeringWorkspaceView) => {
    setTab(view);
    setWorkspaceOverlayOpen(true);
  };
  const openProject = (item: EngineeringProject) => {
    const next = { ...item, lastOpenedAt: new Date().toISOString() };
    const localBinding = getProjectLocalBinding(item.id);
    setSelectedId(item.id);
    // An archived/local project without a current binding cannot start the
    // local-agent assistant. Open its management view so the user gets an
    // actionable rebind entry instead of an apparently inert click.
    setTab(localBinding?.bindingId ? "assistant" : "management");
    setWorkspaceOverlayOpen(!localBinding?.bindingId);
    setOpenProjectIds((ids) =>
      ids.includes(item.id) ? ids : [...ids, item.id].slice(-8),
    );
    setProjects((all) =>
      all.map((current) => (current.id === item.id ? next : current)),
    );
    void saveEngineeringProject(next).catch(() =>
      setMessage("最近打开时间保存失败，工程内容未受影响"),
    );
  };
  const activateProject = (
    id: string,
    view: EngineeringWorkspaceView = tab,
  ) => {
    setSelectedId(id);
    setOpenProjectIds((ids) =>
      ids.includes(id) ? ids : [...ids, id].slice(-8),
    );
    setTab(view);
    setWorkspaceOverlayOpen(
      view === "automation" || view === "management",
    );
  };
  const closeProjectTab = (id: string) => {
    setOpenProjectIds((ids) => {
      const next = ids.filter((value) => value !== id);
      if (selectedId === id) setSelectedId(next[next.length - 1] ?? "");
      return next;
    });
    if (selectedId === id) setWorkspaceOverlayOpen(false);
  };
  const prepareConstraintIntent = (
    value: EngineeringProject,
    enabled = true,
  ) =>
    enabled && !value.constraintIntent
      ? { ...value, constraintIntent: createPortableConstraintIntent() }
      : value;
  const setConstraintInstallChoice = (mode: ConstraintInstallMode | 'none') => {
    const enabled = mode !== 'none';
    constraintModeRef.current = mode === 'none' ? 'general' : mode;
    prepareConstraintsRef.current = enabled;
    setPrepareConstraints(enabled);
  };

  const openImportBrowser = (target?: EngineeringProject) => {
    if (agentState !== "ready") {
      setMessage(
        agentState === "incompatible"
          ? "Local Agent 版本不支持工程扫描，请更新本地助手"
          : "Local Agent 离线；历史结果仍可查看，启动后可导入或重扫",
      );
      return;
    }
    if (!canBrowseDirectories) {
      if (!canUseSystemPicker) {
        setMessage(
          "Local Agent 缺少目录选择能力，请从“本地助手”下载并启动新版便携包",
        );
        return;
      }
      setScanning(true);
      setMessage("当前 Agent 使用兼容模式；请在系统窗口选择已有工程目录…");
      void selectLocalDirectory()
        .then((selection) => {
          if (
            selection.cancelled ||
            !selection.selectionId ||
            !selection.path
          ) {
            setMessage("已取消目录选择，未修改任何项目");
            return;
          }
          return acceptImportDirectory(selection, target);
        })
        .catch((reason) =>
          setMessage(
            `目录选择失败：${reason instanceof Error ? reason.message : String(reason)}`,
          ),
        )
        .finally(() => setScanning(false));
      return;
    }
    setImportTarget(target ?? null);
    setShowImportBrowser(true);
    setMessage("请在页面内选择已有工程目录");
  };
  const applyScanResult = async (
    scan: ProjectScanResult,
    target: EngineeringProject,
    scanMode: ProjectScanMode,
    localPath: string,
    bindingId: string,
    installation = getProjectLocalBinding(target.id)?.constraintInstallation,
  ) => {
    const now = new Date().toISOString();
    const retainExisting = hasRicherExistingInventory(
      target.inventory,
      scan.inventory,
    );
    const next = prepareConstraintIntent(
      {
        ...clearLegacyScanResults(target),
        source: {
          kind: "local-directory" as const,
          displayName: scan.rootName,
        },
        pathStatus: "available" as const,
        lastOpenedAt: now,
        inventory: retainExisting ? target.inventory : scan.inventory,
        artifacts: retainExisting ? target.artifacts : scan.artifacts,
        updatedAt: now,
      },
      false,
    );
    const successMessage = retainExisting
      ? `本次${scanMode === "extended" ? "扩大范围" : "标准"}扫描仍不完整且覆盖少于已有清单；原有工程清单和产物证据未被覆盖`
      : scan.inventory.truncated
        ? scanMode === "extended"
          ? "扩大范围清单仍达到安全上限；已保留本次目录清单"
          : "标准目录清单达到上限；可扩大范围重扫"
        : `工程目录清单已完成${scanMode === "extended" ? "扩大范围" : "标准"}更新`;
    const saved = await commit(next, successMessage);
    if (!saved) throw new Error("工程档案保存失败");
    saveProjectLocalBinding({
      projectId: next.id,
      path: localPath,
      bindingId,
      autoConnectAi: getProjectLocalBinding(next.id)?.autoConnectAi,
      verifiedAt: now,
      constraintInstallation: installation,
    });
    return next;
  };
  const rescanProject = async (
    target: EngineeringProject,
    scanMode: ProjectScanMode = "standard",
  ) => {
    const currentBinding = getProjectLocalBinding(target.id);
    if (!currentBinding?.bindingId) {
      setMessage(
        currentBinding
          ? "旧版目录授权需要重新确认，请重新定位工程目录"
          : "该项目尚未关联本机目录，请先定位工程目录",
      );
      openImportBrowser(target);
      return;
    }
    setScanning(true);
    setMessage(
      scanMode === "extended"
        ? "正在扩大工程目录清单范围…"
        : "正在更新工程目录清单…",
    );
    try {
      const scan = await scanBoundProject(currentBinding.bindingId, scanMode);
      await applyScanResult(
        scan,
        target,
        scanMode,
        currentBinding.path,
        currentBinding.bindingId,
        currentBinding.constraintInstallation,
      );
      setStartupScanStatus((all) => ({ ...all, [target.id]: "" }));
    } catch (reason) {
      if (isProjectBindingFailure(reason)) {
        openImportBrowser(target);
        setMessage(
          "原目录授权已失效，请重新选择当前工程目录；确认前不会修改工程档案",
        );
        return;
      }
      setMessage(
        `已授权目录重扫失败：${reason instanceof Error ? reason.message : String(reason)}；请使用“更换目录”重新定位，原结果未被覆盖`,
      );
    } finally {
      setScanning(false);
    }
  };
  const acceptImportDirectory = (
    selection: LocalPathSelection,
    target?: EngineeringProject,
  ) => {
    if (target && selection.selectionId && selection.path) {
      setRelocation({ selection, target });
      return;
    }
    return importDirectory(selection);
  };
  const importDirectory = async (selection: LocalPathSelection) => {
    if (!selection.selectionId || !selection.path) {
      setMessage("目录授权无效，请重新选择");
      return;
    }
    setScanning(true);
    setMessage("正在导入工程目录…");
    const selectionId = selection.selectionId;
    let constraintOperationId = "",
      newBindingId = "",
      constraintWarning = "",
      saved = false,
      retainSelection = false;
    let installation: ProjectConstraintInstallation | null = null;
    try {
      if (bindingSupported)
        newBindingId = (await createProjectBinding(selectionId)).bindingId;
      if (prepareConstraintsRef.current) {
        if (!canInstallConstraints)
          constraintWarning =
            "Local Agent 不支持约束文档安装，可更新本地助手后重试";
        else {
          setMessage("正在安装所选通用/嵌入式约束文档…");
          try {
            installation = await installProjectConstraints(selectionId, constraintModeRef.current);
            constraintOperationId = installation.operationId;
          } catch (reason) {
            const detail =
              reason instanceof Error ? reason.message : String(reason);
            constraintWarning = `约束文档未安装：${detail}；工程档案仍会保存，请检查工程目录后再重试安装`;
          }
        }
      }
      const now = new Date().toISOString();
      const directoryName = selection.name?.trim() || "本地工程";
      const next = prepareConstraintIntent(
        {
          ...createEngineeringProject(directoryName),
          source: { kind: "local-directory", displayName: directoryName },
          pathStatus: "available",
          lastOpenedAt: now,
          updatedAt: now,
        },
        prepareConstraintsRef.current,
      );
      saved = await commit(
        next,
        installation
          ? `工程目录已导入，.ai/MERGED_CONSTRAINTS.md 已生成`
          : constraintWarning
            ? `工程目录已导入；${constraintWarning}`
            : "工程目录已导入；未扫描目录内容",
      );
      if (!saved) throw new Error("工程档案保存失败");
      saveProjectLocalBinding({
        projectId: next.id,
        path: selection.path,
        bindingId: newBindingId || undefined,
        verifiedAt: now,
        constraintInstallation: installation
          ? {
              packageDigest: installation.packageDigest,
              installedAt: installation.installedAt,
              createdFiles: installation.createdFiles,
              updatedEntries: installation.updatedEntries,
            }
          : undefined,
      });
      if (!newBindingId && selection.expiresAt) {
        saveProjectCliAuthorization({
          projectId: next.id,
          selectionId,
          path: selection.path,
          expiresAt: selection.expiresAt,
        });
        retainSelection = true;
      }
      activateProject(next.id, "assistant");
    } catch (reason) {
      let rollback = "";
      if (newBindingId && !saved)
        await revokeProjectBinding(newBindingId).catch(() => undefined);
      if (constraintOperationId && !saved) {
        try {
          await rollbackProjectConstraints(constraintOperationId);
          rollback = "；已回滚本次约束接入";
        } catch {
          rollback = "；约束接入回滚失败，请检查工程内文件是否已被并发修改";
        }
      }
      setMessage(
        `工程导入失败：${reason instanceof Error ? reason.message : String(reason)}${rollback}；未保存不完整工程档案`,
      );
    } finally {
      if (!retainSelection)
        await revokeLocalPath(selectionId).catch(() => undefined);
      setScanning(false);
    }
  };
  const scanDirectory = async (
    selection: LocalPathSelection,
    target?: EngineeringProject,
    autoConnectAi?: boolean,
  ) => {
    if (!selection.selectionId || !selection.path) {
      setMessage("目录授权无效，请重新选择");
      return;
    }
    const previousBinding = target ? getProjectLocalBinding(target.id) : null;
    setScanning(true);
    setMessage("正在建立有界工程目录清单…");
    const selectionId = selection.selectionId,
      previousBindingId = previousBinding?.bindingId;
    let constraintOperationId = "",
      newBindingId = "",
      constraintWarning = "";
    let installation: ProjectConstraintInstallation | null = null,
      saved = false,
      retainSelection = false;
    try {
      if (bindingSupported)
        newBindingId = (await createProjectBinding(selectionId)).bindingId;
      const scan = newBindingId
          ? await scanBoundProject(newBindingId)
          : await scanSelectedProject(selectionId),
        now = new Date().toISOString();
      if (prepareConstraintsRef.current && !target) {
        if (!canInstallConstraints)
          constraintWarning =
            "Local Agent 不支持约束文档安装，可更新本地助手后重试";
        else {
          setMessage("正在安装所选通用/嵌入式约束文档…");
          try {
            installation = await installProjectConstraints(selectionId, constraintModeRef.current);
            constraintOperationId = installation.operationId;
          } catch (reason) {
            const detail =
              reason instanceof Error ? reason.message : String(reason);
            constraintWarning = `约束文档未安装：${detail}；工程档案仍会保存，请检查工程目录后再重试安装`;
          }
        }
      }
      const base = target ?? createEngineeringProject(scan.rootName);
      const next: EngineeringProject = prepareConstraintIntent(
        {
          ...clearLegacyScanResults(base),
          name: target?.name || scan.rootName,
          source: { kind: "local-directory", displayName: scan.rootName },
          pathStatus: "available",
          lastOpenedAt: now,
          inventory: scan.inventory,
          artifacts: scan.artifacts,
          updatedAt: now,
        },
        prepareConstraintsRef.current && !target,
      );
      const warnings = [
        constraintWarning,
        scan.inventory.truncated ? "扫描已达到资源上限，请查看警告" : "",
      ]
        .filter(Boolean)
        .join("；");
      saved = await commit(
        next,
        target
          ? "工程目录已重新定位；原有约束文档未被调用或修改"
          : installation
            ? `工程已接入，.ai/MERGED_CONSTRAINTS.md 已生成${warnings ? `；${warnings}` : ""}`
            : warnings
              ? `工程目录已接入；${warnings}`
              : "工程目录已接入",
      );
      if (!saved) throw new Error("工程档案保存失败");
      saveProjectLocalBinding({
        projectId: next.id,
        path: selection.path,
        bindingId: newBindingId || undefined,
        autoConnectAi,
        verifiedAt: now,
        constraintInstallation: installation
          ? {
              packageDigest: installation.packageDigest,
              installedAt: installation.installedAt,
              createdFiles: installation.createdFiles,
              updatedEntries: installation.updatedEntries,
            }
          : previousBinding?.constraintInstallation,
      });
      if (target) {
        closeStoredProjectCliSession(next.id);
        clearProjectCliAuthorization(next.id);
        setStartupScanStatus((all) => ({ ...all, [next.id]: "" }));
      }
      if (autoConnectAi !== false && !newBindingId && selection.expiresAt) {
        saveProjectCliAuthorization({
          projectId: next.id,
          selectionId,
          path: selection.path,
          expiresAt: selection.expiresAt,
        });
        retainSelection = true;
      }
      activateProject(next.id, !target || autoConnectAi ? "assistant" : tab);
      if (previousBindingId && previousBindingId !== newBindingId)
        await revokeProjectBinding(previousBindingId).catch(() => undefined);
    } catch (reason) {
      let rollback = "";
      if (newBindingId && !saved)
        await revokeProjectBinding(newBindingId).catch(() => undefined);
      if (constraintOperationId && !saved) {
        try {
          await rollbackProjectConstraints(constraintOperationId);
          rollback = "；已回滚本次约束接入";
        } catch {
          rollback = "；约束接入回滚失败，请检查工程内文件是否已被并发修改";
        }
      }
      setMessage(
        `${target ? "工程目录重新定位" : "工程导入"}失败：${reason instanceof Error ? reason.message : String(reason)}${rollback}；原有工程档案未被覆盖`,
      );
    } finally {
      if (!retainSelection)
        await revokeLocalPath(selectionId).catch(() => undefined);
      setScanning(false);
    }
  };

  const addManualProject = () => {
    const created = prepareConstraintIntent(
      createEngineeringProject(`工程项目 ${projects.length + 1}`),
    );
    void commit(
      created,
      created.constraintIntent
        ? "已创建空白工程档案并生成约束接入意图"
        : "已创建空白工程档案",
    );
    activateProject(created.id, "details");
  };
  const openLocalProjectDialog = () => {
    if (agentState !== "ready") {
      setMessage(
        agentState === "incompatible"
          ? "Local Agent 版本不支持工程扫描，请更新本地助手"
          : "Local Agent 离线；请启动便携包后重试",
      );
      return;
    }
    if (!canCreateLocalProject || !canBrowseDirectories) {
      setMessage(
        "当前便携包已连接，但版本过旧，不能安全创建本地目录；请在“本地助手”下载并启动新版后重试",
      );
      return;
    }
    setShowCreate(true);
    setShowDirectoryBrowser(true);
  };
  const continuePendingProjectAction = (installConstraints: ConstraintInstallMode | 'none') => {
    const action = pendingProjectAction;
    setConstraintInstallChoice(installConstraints);
    setPendingProjectAction(null);
    if (action === "create") openLocalProjectDialog();
    else if (action === "import") openImportBrowser();
  };
  const acceptProjectParent = (selected: LocalPathSelection) => {
    if (projectParent?.selectionId)
      void revokeLocalPath(projectParent.selectionId).catch(() => undefined);
    setProjectParent(selected);
    setShowDirectoryBrowser(false);
    setMessage(`已选择父目录：${selected.path}`);
  };
  const closeLocalProjectDialog = async () => {
    if (projectParent?.selectionId)
      await revokeLocalPath(projectParent.selectionId).catch(() => undefined);
    setProjectParent(null);
    setShowDirectoryBrowser(false);
    setShowCreate(false);
    setProjectName("");
    setMessage("");
  };
  const createLocalProject = async () => {
    if (!canCreateLocalProject) {
      setMessage("Local Agent 不支持本地工程目录创建，请更新本地助手");
      return;
    }
    if (!projectParent?.selectionId || !projectParent.path) {
      setMessage("请先选择并确认本地父目录");
      return;
    }
    setCreating(true);
    setMessage("正在创建本地工程目录…");
    let parentSelectionId = projectParent.selectionId,
      targetSelectionId = "",
      operationId = "",
      constraintOperationId = "",
      newBindingId = "",
      saved = false,
      retainTargetSelection = false;
    let installation: ProjectConstraintInstallation | null = null;
    try {
      const created = await createProjectDirectory(
          parentSelectionId,
          projectName,
        ),
        now = new Date().toISOString();
      operationId = created.operationId;
      targetSelectionId = created.selectionId ?? "";
      if (bindingSupported && targetSelectionId)
        newBindingId = (await createProjectBinding(targetSelectionId))
          .bindingId;
      if (prepareConstraintsRef.current) {
        if (!canInstallConstraints || !targetSelectionId)
          throw new Error(
            "Local Agent 不支持新工程约束文档安装，请更新本地助手",
          );
        setMessage("目录已创建，正在校验并安装约束文档…");
        installation = await installProjectConstraints(targetSelectionId, constraintModeRef.current);
        constraintOperationId = installation.operationId;
      }
      const next = prepareConstraintIntent(
        {
          ...createEngineeringProject(created.name),
          source: { kind: "local-directory", displayName: created.name },
          pathStatus: "available",
          lastOpenedAt: now,
          updatedAt: now,
        },
        prepareConstraintsRef.current,
      );
      saved = await commit(
        next,
        prepareConstraintsRef.current
          ? `已创建本地工程“${created.name}”并安装约束文档`
          : `已创建本地工程目录“${created.name}”`,
      );
      if (!saved) throw new Error("工程目录已创建，但工程档案保存失败");
      saveProjectLocalBinding({
        projectId: next.id,
        path: created.path,
        bindingId: newBindingId || undefined,
        verifiedAt: now,
        constraintInstallation: installation
          ? {
              packageDigest: installation.packageDigest,
              installedAt: installation.installedAt,
              createdFiles: installation.createdFiles,
              updatedEntries: installation.updatedEntries,
            }
          : undefined,
      });
      if (targetSelectionId && created.expiresAt) {
        saveProjectCliAuthorization({
          projectId: next.id,
          selectionId: targetSelectionId,
          path: created.path,
          expiresAt: created.expiresAt,
        });
        retainTargetSelection = true;
      }
      activateProject(next.id, "assistant");
      setShowCreate(false);
      setProjectName("");
    } catch (reason) {
      let rollback = "";
      if (newBindingId && !saved)
        await revokeProjectBinding(newBindingId).catch(() => undefined);
      if (constraintOperationId && !saved) {
        try {
          await rollbackProjectConstraints(constraintOperationId);
          rollback += "；已回滚本次约束接入";
        } catch {
          rollback += "；约束接入未能自动回滚，请检查是否存在并发修改";
        }
      }
      if (operationId && !saved) {
        try {
          await rollbackProjectDirectory(operationId);
          rollback += "；已回滚本次创建的空目录";
        } catch {
          rollback += "；空目录未能自动回滚，请检查其中是否已出现用户文件";
        }
      }
      setMessage(
        `本地工程创建失败：${reason instanceof Error ? reason.message : String(reason)}${rollback}`,
      );
    } finally {
      if (targetSelectionId && !retainTargetSelection)
        await revokeLocalPath(targetSelectionId).catch(() => undefined);
      if (parentSelectionId)
        await revokeLocalPath(parentSelectionId).catch(() => undefined);
      setProjectParent(null);
      setCreating(false);
    }
  };
  const removeProject = async () => {
    if (
      !project ||
      !window.confirm(`删除工程项目“${project.name}”？本地源码不会被删除。`)
    )
      return;
    const removedBinding = getProjectLocalBinding(project.id);
    await deleteEngineeringProject(project.id);
    deleteProjectLocalBinding(project.id);
    if (removedBinding?.bindingId)
      await revokeProjectBinding(removedBinding.bindingId).catch(
        () => undefined,
      );
    const rest = projects.filter((item) => item.id !== project.id),
      open = openProjectIds.filter((id) => id !== project.id);
    setProjects(rest);
    setOpenProjectIds(open);
    setSelectedId(open[open.length - 1] ?? rest[0]?.id ?? "");
    setMessage("工程记录和目录授权已删除，本地目录未改变");
  };
  const downloadProject = () => {
    if (project)
      downloadBrowserText(
        createEngineeringProjectArchive(project),
        `embedkit-project-${project.name || project.id}.json`,
        "application/json;charset=utf-8",
      );
  };
  const importProject = async (file: File) => {
    try {
      if (file.size > ENGINEERING_PROJECT_ARCHIVE_MAX_BYTES)
        throw new Error("工程档案超过 4 MiB 上限");
      const { project: imported, legacy } = parseEngineeringProjectArchive(
        await file.text(),
      );
      const next = prepareConstraintIntent(imported);
      await commit(
        next,
        legacy
          ? "旧项目已导入并准备约束接入；本地目录仍需重新授权"
          : "工程档案已导入；约束接入意图已保留或生成，本机目录需重新定位",
      );
      activateProject(next.id, "overview");
    } catch (reason) {
      setMessage(
        `导入失败：${reason instanceof Error ? reason.message : String(reason)}`,
      );
    }
  };
  const addFeature = () => {
    if (project)
      updateProject({
        features: [
          ...(project.features ?? []),
          createProjectFeature(
            `程序功能 ${(project.features?.length ?? 0) + 1}`,
          ),
        ],
      });
  };
  const updateFeature = (id: string, patch: Partial<ProjectFeature>) => {
    if (project)
      updateProject({
        features: (project.features ?? []).map((item) =>
          item.id === id
            ? { ...item, ...patch, updatedAt: new Date().toISOString() }
            : item,
        ),
      });
  };
  const addRequirement = () => {
    if (project)
      updateProject({
        environmentRequirements: [
          ...(project.environmentRequirements ?? []),
          createEnvironmentRequirement(
            `开发工具 ${(project.environmentRequirements?.length ?? 0) + 1}`,
          ),
        ],
      });
  };
  const updateRequirement = (
    id: string,
    patch: Partial<ProjectEnvironmentRequirement>,
  ) => {
    if (project)
      updateProject({
        environmentRequirements: (project.environmentRequirements ?? []).map(
          (item) => (item.id === id ? { ...item, ...patch } : item),
        ),
      });
  };

  return (
    <div className="h-full overflow-hidden p-3">
      <div
        className="mx-auto flex h-full max-w-[1920px] flex-col gap-2"
      >
        <EngineeringWorkspaceChrome
          projects={projects}
          projectPaths={Object.fromEntries(projects.map((item) => [item.id, getProjectLocalBinding(item.id)?.path ?? ""]))}
          openProjectIds={openProjectIds}
          activeProjectId={project?.id ?? ""}
          activeView={tab}
          overlayOpen={workspaceOverlayOpen}
          aiTools={aiTools ?? []}
          aiToolId={aiToolId}
          aiModel={aiModel}
          actualAiModel={
            project && observedModels[project.id]?.toolId === aiToolId
              ? observedModels[project.id]?.model
              : undefined
          }
          message={message}
          busy={scanning || creating}
          canCreate={agentState !== "checking"}
          canImport={
            agentState === "ready" &&
            (canBrowseDirectories || canUseSystemPicker)
          }
          onOpenProject={openProject}
          onCloseProject={closeProjectTab}
          onSelectView={(view) => {
            if (view === "automation" || view === "management")
              openWorkspaceOverlay(view);
            else {
              setTab(view);
              setWorkspaceOverlayOpen(false);
            }
          }}
          onSelectAiTool={(toolId) => {
            setAiToolId(saveAiCliToolId(toolId));
            setAiModel(toolId ? loadAiCliModel(toolId) : "");
          }}
          onOpenAiSettings={() =>
            navigate(
              `/ai?settings=cli&returnTo=${encodeURIComponent(`${location.pathname}${location.search}`)}`,
            )
          }
          onNewLocalProject={() => setPendingProjectAction("create")}
          onImportDirectory={() => setPendingProjectAction("import")}
          onCreateBlank={addManualProject}
          onImportArchive={(file) => void importProject(file)}
          onRescan={() => {
            if (project) void rescanProject(project);
          }}
          onRelocate={() => {
            if (project) openImportBrowser(project);
          }}
          onOpenPath={() => {
            const bindingId = project ? getProjectLocalBinding(project.id)?.bindingId : undefined;
            if (!bindingId) {
              setMessage("当前项目尚未绑定可用的本机目录，请先导入或定位项目目录");
              return;
            }
            void openProjectPath(bindingId).then(() => setMessage("已打开项目路径")).catch((reason) => setMessage(`打开项目路径失败：${reason instanceof Error ? reason.message : String(reason)}`));
          }}
          onExport={downloadProject}
          onDelete={() => void removeProject()}
        />
        {project && startupScanStatus[project.id] && (
          <p role="status" className="break-words px-3 text-xs text-gray-400">
            {startupScanStatus[project.id]}
          </p>
        )}
        <main className="relative min-h-0 flex-1 overflow-hidden rounded-xl border border-[#30363d] bg-[#0d1117]">
          {!project ? (
            <div className="flex h-full min-h-[520px] flex-col items-center justify-center p-8 text-center">
              <span className="mb-4 rounded-2xl bg-blue-500/10 p-4 text-blue-400">
                <FolderSearch size={34} />
              </span>
              <h2 className="text-xl font-semibold">从本地工程开始</h2>
              <p className="mt-2 max-w-2xl text-xs leading-6 text-gray-500">
                在 EmbedKit 内浏览电脑目录，新建工程或导入已有源码。Local Agent
                只处理你确认的目录，不上传源码。
              </p>
              <div className="mt-6 grid w-full max-w-2xl gap-3 sm:grid-cols-2">
                <button
                  aria-label="新建本地工程"
                  onClick={() => setPendingProjectAction("create")}
                  disabled={agentState === "checking" || creating}
                  className="rounded-xl border border-blue-500/30 bg-blue-500/10 p-5 text-left disabled:opacity-40"
                >
                  <FolderOpen size={22} className="text-blue-400" />
                  <b className="mt-3 block text-sm text-blue-200">
                    新建本地工程
                  </b>
                  <span className="mt-1 block text-[10px] leading-5 text-gray-500">
                    选择父目录、预览完整路径并确认是否安装约束文档
                  </span>
                </button>
                <button
                  aria-label="导入已有工程目录"
                  onClick={() => setPendingProjectAction("import")}
                  disabled={
                    scanning ||
                    agentState !== "ready" ||
                    (!canBrowseDirectories && !canUseSystemPicker)
                  }
                  className="rounded-xl border border-green-500/30 bg-green-500/10 p-5 text-left disabled:opacity-40"
                >
                  <FolderSearch size={22} className="text-green-400" />
                  <b className="mt-3 block text-sm text-green-200">
                    导入已有工程目录
                  </b>
                  <span className="mt-1 block text-[10px] leading-5 text-gray-500">
                    扫描目录前确认是否生成 .ai/MERGED_CONSTRAINTS.md
                  </span>
                </button>
                <button
                  aria-label="新建空白档案"
                  onClick={addManualProject}
                  className="rounded-xl border border-[#30363d] bg-[#111820] p-5 text-left"
                >
                  <Plus size={22} className="text-gray-400" />
                  <b className="mt-3 block text-sm text-gray-200">新建空白档案</b>
                  <span className="mt-1 block text-[10px] leading-5 text-gray-500">不绑定目录也可先建立可迁移的工程记录</span>
                </button>
                <label className="cursor-pointer rounded-xl border border-purple-500/30 bg-purple-500/10 p-5 text-left">
                  <FileUp size={22} className="text-purple-400" />
                  <b className="mt-3 block text-sm text-purple-200">导入 JSON 档案</b>
                  <span className="mt-1 block text-[10px] leading-5 text-gray-500">恢复版本化工程记录，随后按需重新定位本机目录</span>
                  <input aria-label="导入 JSON 档案" type="file" accept="application/json,.json" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importProject(file); event.currentTarget.value = ""; }} />
                </label>
              </div>
              <p className="mt-4 text-[10px] text-gray-600">
                {agentState === "checking"
                  ? "正在检查 Local Agent…"
                  : agentState === "ready" &&
                      canCreateLocalProject &&
                      canBrowseDirectories
                    ? "Local Agent 已就绪"
                    : agentState === "ready"
                      ? "Local Agent 已连接，但部分项目能力需要升级；已有工程仍可兼容导入"
                      : agentState === "incompatible"
                        ? "请更新 Local Agent 以支持工程扫描"
                        : "Local Agent 离线；仍可导入已有工程档案或创建空白档案"}
              </p>
            </div>
          ) : (
            <>
              <div
                className={`h-full ${tab === "assistant" || workspaceOverlayOpen ? "p-3" : "space-y-4 overflow-y-auto p-4 scrollbar-thin"}`}
              >
                {tab !== "assistant" && !workspaceOverlayOpen && (
                  <div className="flex items-center gap-3 border-b border-[#30363d] pb-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h2 className="truncate text-base font-semibold">
                          {project.name}
                        </h2>
                        <button
                          onClick={() =>
                            updateProject({ favorite: !project.favorite })
                          }
                          title="收藏工程"
                        >
                          <Star
                            size={13}
                            className={
                              project.favorite
                                ? "fill-yellow-400 text-yellow-400"
                                : "text-gray-600"
                            }
                          />
                        </button>
                      </div>
                      <p className="truncate text-[9px] text-gray-600">
                        {binding?.path ?? "未绑定本机目录"} ·{" "}
                        {project.inventory?.scannedAt
                          ? `扫描于 ${new Date(project.inventory.scannedAt).toLocaleString()}`
                          : "尚未扫描"}
                      </p>
                    </div>
                  </div>
                )}
                {tab === "overview" && (
                  <>
                    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
                      {[
                        ["文件", project.inventory?.fileCount ?? 0],
                        ["目录", project.inventory?.directoryCount ?? 0],
                        ["源码清单", project.inventory?.sourceFileCount ?? 0],
                        ["配置清单", project.inventory?.configFileCount ?? 0],
                        ["构建产物元数据", project.artifacts?.length ?? 0],
                      ].map(([label, value]) => (
                        <article
                          key={label}
                          className="rounded-xl border border-[#30363d] bg-[#111820] p-3"
                        >
                          <p className="text-[10px] text-gray-600">{label}</p>
                          <b className="mt-1 block text-lg">{value}</b>
                        </article>
                      ))}
                    </section>
                    <section
                      aria-label="AI 约束接入"
                      className="rounded-xl border border-blue-500/25 bg-blue-500/[0.04] p-4"
                    >
                      <div className="flex flex-wrap items-start gap-3">
                        <span className="rounded-lg bg-blue-500/10 p-2 text-blue-300">
                          <ShieldCheck size={18} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <h3 className="text-sm font-semibold">AI 约束接入</h3>
                          <p className="mt-1 text-[10px] leading-5 text-gray-500">
                            导入层只建立目录授权和基础清单；选择安装嵌入式专用约束时才生成
                            `.ai/MERGED_CONSTRAINTS.md`。不安装时沿用项目现有规则和 AI 工具通用配置；导入不会自动解析 BOM、EDA、固件或源码。
                          </p>
                        </div>
                        <button
                          onClick={() =>
                            void commit(
                              {
                                ...project,
                                constraintIntent:
                                  createPortableConstraintIntent(),
                                updatedAt: new Date().toISOString(),
                              },
                              "约束接入意图已重新生成",
                            )
                          }
                          className="rounded border border-blue-500/30 px-3 py-1.5 text-[10px] text-blue-300"
                        >
                          {project.constraintIntent
                            ? "重新生成意图"
                            : "生成接入意图"}
                        </button>
                      </div>
                      <div className="mt-3 grid gap-2 text-[10px] sm:grid-cols-2 xl:grid-cols-4">
                        <p className="rounded border border-[#30363d] bg-[#0d1117] p-2">
                          <span className="text-gray-600">Agent</span>
                          <b className="mt-1 block">
                            {agentState === "ready"
                              ? "在线"
                              : agentState === "checking"
                                ? "检查中"
                                : agentState === "offline"
                                  ? "离线"
                                  : "不兼容"}
                          </b>
                        </p>
                        <p className="rounded border border-[#30363d] bg-[#0d1117] p-2">
                          <span className="text-gray-600">中央运行包</span>
                          <b className="mt-1 block">
                            {constraintStatusState === "checking"
                              ? "检查中"
                              : constraintStatus?.packageStore.state ===
                                  "read-only-recovery"
                                ? "本地状态损坏，仅读恢复"
                                : constraintStatus?.packageStore
                                      .activeRuntimeBundleSha256
                                  ? `正式包 ${constraintStatus.packageStore.activeRuntimeBundleSha256.slice(0, 12)}…`
                                  : constraintStatus
                                    ? `${constraintStatus.packageStore.releaseCount} 个已验证包，未激活`
                                    : "不可用"}
                          </b>
                        </p>
                        <p className="rounded border border-[#30363d] bg-[#0d1117] p-2">
                          <span className="text-gray-600">工程意图</span>
                          <b className="mt-1 block">
                            {project.constraintIntent
                              ? `已保存 ${project.constraintIntent.intentDigest.slice(0, 12)}…`
                              : "未准备"}
                          </b>
                        </p>
                        <p className="rounded border border-[#30363d] bg-[#0d1117] p-2">
                          <span className="text-gray-600">本机规则入口</span>
                          <b
                            className={`mt-1 block ${binding?.constraintInstallation ? "text-green-300" : "text-yellow-300"}`}
                          >
                            {binding?.constraintInstallation
                            ? `${binding.constraintInstallation.mode === "general" ? "AGENTS.md + .ai-engineering/通用约束" : binding.constraintInstallation.mode === "embedded" ? "AGENTS.md + .ai-engineering/嵌入式约束" : ".ai/MERGED_CONSTRAINTS.md"} · ${binding.constraintInstallation.packageDigest.slice(0, 12)}…`
                              : "未记录约束安装"}
                          </b>
                        </p>
                      </div>
                      <p className="mt-3 text-[10px] text-yellow-400">
                        原有 AGENTS.md、CLAUDE.md、GEMINI.md、AI-INSTRUCTIONS.md
                        和 Copilot 指令保持不变；已生成合并文件时，EmbedKit 启动的 AI CLI 会加载该文件。
                      </p>
                    </section>
                    <section className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_300px]">
                      <section
                        aria-label="工程接入分层"
                        className="rounded-xl border border-[#30363d] bg-[#111820] p-4"
                      >
                        <h3 className="text-sm font-semibold">工程接入分层</h3>
                        <div className="mt-3 grid gap-3 text-xs sm:grid-cols-3">
                          <p className="rounded border border-[#30363d] bg-[#0d1117] p-3">
                            <span className="text-gray-600">导入层</span>
                            <b className="mt-1 block">目录授权与基础清单</b>
                          </p>
                          <p className="rounded border border-[#30363d] bg-[#0d1117] p-3">
                            <span className="text-gray-600">约束层</span>
                            <b className="mt-1 block">项目规则合并与冲突保护</b>
                          </p>
                          <p className="rounded border border-[#30363d] bg-[#0d1117] p-3">
                            <span className="text-gray-600">执行层</span>
                            <b className="mt-1 block">
                              AI 按当前任务加载专业规则
                            </b>
                          </p>
                        </div>
                        <p className="mt-3 text-[10px] leading-5 text-gray-500">
                          BOM、EDA、固件和源码分析不在导入时自动运行，也不会以扫描结果冒充专业结论。请在右侧进入本机
                          AI 命令行并说明具体任务。
                        </p>
                        {project.inventory?.excludedDirectoryCount ? (
                          <p className="mt-2 text-[10px] text-gray-600">
                            基础清单已排除{" "}
                            {project.inventory.excludedDirectoryCount}{" "}
                            个运行、缓存或元数据目录。
                          </p>
                        ) : null}
                      </section>
                      <aside className="rounded-xl border border-[#30363d] bg-[#111820] p-4">
                        <h3 className="text-sm font-semibold">继续工作</h3>
                        <div className="mt-3 grid gap-2">
                          <button
                            onClick={() => setTab("assistant")}
                            className="flex items-center gap-2 rounded border border-purple-500/30 bg-purple-500/5 p-2.5 text-left text-xs hover:bg-purple-500/10"
                          >
                            <Bot size={14} className="text-purple-300" />
                            <span>
                              <b className="block">本机 AI 命令行</b>
                              <small className="text-gray-600">
                                在当前工程中调用已检测到的本机 AI CLI
                              </small>
                            </span>
                          </button>
                          <button
                            onClick={() => navigate("/environment")}
                            className="flex items-center gap-2 rounded border border-[#30363d] p-2.5 text-left text-xs hover:bg-white/5"
                          >
                            <MonitorCog size={14} className="text-blue-400" />
                            <span>
                              <b className="block">开发环境</b>
                              <small className="text-gray-600">
                                核验已识别的软件需求
                              </small>
                            </span>
                          </button>
                          <button
                            onClick={() => navigate("/resources")}
                            className="flex items-center gap-2 rounded border border-[#30363d] p-2.5 text-left text-xs hover:bg-white/5"
                          >
                            <BookOpen size={14} className="text-green-400" />
                            <span>
                              <b className="block">资料中心</b>
                              <small className="text-gray-600">
                                查询芯片与官方资料
                              </small>
                            </span>
                          </button>
                        </div>
                      </aside>
                    </section>
                  </>
                )}
                {tab === "structure" && (
                  <section className="grid gap-4 xl:grid-cols-2">
                    <div className="rounded-xl border border-[#30363d] bg-[#111820]">
                      <div className="border-b border-[#30363d] p-3">
                        <h3 className="flex items-center gap-2 text-sm font-semibold">
                          <Boxes size={14} className="text-blue-400" />
                          工程结构
                        </h3>
                        <p className="mt-1 text-[9px] text-gray-600">
                          只保存最多 800 条相对路径预览；不保存源码内容。
                        </p>
                      </div>
                      <div className="max-h-[560px] overflow-y-auto p-2 font-mono text-[10px] scrollbar-thin">
                        {project.inventory?.entries.map((entry) => (
                          <p
                            key={`${entry.kind}:${entry.path}`}
                            className="flex items-center gap-2 rounded px-2 py-1 hover:bg-white/[0.03]"
                          >
                            <span
                              className={
                                entry.kind === "directory"
                                  ? "text-yellow-400"
                                  : entry.category === "source"
                                    ? "text-blue-400"
                                    : entry.category === "artifact"
                                      ? "text-purple-400"
                                      : "text-gray-500"
                              }
                            >
                              {entry.kind === "directory"
                                ? "DIR"
                                : (entry.category ?? "FILE").toUpperCase()}
                            </span>
                            <span className="min-w-0 flex-1 truncate">
                              {entry.path}
                            </span>
                            {entry.byteLength !== undefined && (
                              <span className="text-gray-700">
                                {formatSize(entry.byteLength)}
                              </span>
                            )}
                          </p>
                        ))}
                        {!project.inventory && (
                          <p className="py-10 text-center text-gray-600">
                            请先定位并扫描工程目录
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#30363d] bg-[#111820]">
                      <div className="border-b border-[#30363d] p-3">
                        <h3 className="flex items-center gap-2 text-sm font-semibold">
                          <Archive size={14} className="text-purple-400" />
                          构建产物
                        </h3>
                        <p className="mt-1 text-[9px] text-gray-600">
                          当前只记录类型、相对路径、大小和修改时间，不复制文件内容。
                        </p>
                      </div>
                      <div className="space-y-2 p-3">
                        {project.artifacts?.map((artifact) => (
                          <article
                            key={artifact.path}
                            className="flex items-center gap-3 rounded border border-[#30363d] bg-[#0d1117] p-3"
                          >
                            <span className="rounded bg-purple-500/10 px-2 py-1 font-mono text-[10px] uppercase text-purple-300">
                              {artifact.kind}
                            </span>
                            <div className="min-w-0 flex-1">
                              <b className="block truncate text-xs">
                                {artifact.path}
                              </b>
                              <small className="text-[9px] text-gray-600">
                                {formatSize(artifact.byteLength)} ·{" "}
                                {new Date(artifact.modifiedAt).toLocaleString()}
                              </small>
                            </div>
                          </article>
                        ))}
                        {!project.artifacts?.length && (
                          <p className="py-10 text-center text-xs text-gray-600">
                            未发现受支持的 BIN、HEX、ELF、MAP 或 SREC 产物
                          </p>
                        )}
                      </div>
                    </div>
                  </section>
                )}
                {openProjectIds.map((id) => {
                  const openedProject = projects.find((item) => item.id === id),
                    openedBinding = getProjectLocalBinding(id);
                  return openedProject ? (
                    <div
                      key={id}
                      className={
                        (tab === "assistant" || workspaceOverlayOpen) &&
                        id === project.id
                          ? "h-full"
                          : "hidden"
                      }
                    >
                      <ProjectCliChat
                        key={
                          openedBinding?.bindingId ?? openedBinding?.path ?? id
                        }
                        project={openedProject}
                        binding={openedBinding}
                        relatedProjects={relatedAiProjectPaths(projects, id)}
                        preferredToolId={aiToolId}
                        preferredModel={aiModel}
                        availableTools={aiTools}
                        onOpenAiSettings={() =>
                          navigate(
                            `/ai?settings=cli&returnTo=${encodeURIComponent(`${location.pathname}${location.search}`)}`,
                          )
                        }
                        onObservedModel={recordObservedModel}
                      />
                    </div>
                  ) : null;
                })}
                {tab === "automation" && (
                  <div
                    data-testid="workspace-overlay-backdrop"
                    className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 p-4 sm:p-6"
                    onMouseDown={(event) => {
                      if (event.target === event.currentTarget) {
                        setWorkspaceOverlayOpen(false);
                        setTab("assistant");
                      }
                    }}
                  >
                    <div
                      role="dialog"
                      aria-modal="true"
                      aria-label={`${project.name}工作区`}
                      className="h-full w-full max-w-6xl overflow-hidden rounded-xl border border-[#30363d] bg-[#0d1117] shadow-2xl shadow-black/70"
                    >
                      <ProjectAutomationPanel
                        key={project.id}
                        project={project}
                        binding={binding}
                        supported={inspectionSupported}
                        workflowControlSupported={workflowControlSupported}
                        calendarSupported={calendarSupported}
                      />
                    </div>
                  </div>
                )}
                {tab === "management" && (
                  <div
                    data-testid="workspace-overlay-backdrop"
                    className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 p-4 sm:p-6"
                    onMouseDown={(event) => {
                      if (event.target === event.currentTarget) {
                        setWorkspaceOverlayOpen(false);
                        setTab("assistant");
                      }
                    }}
                  >
                  <section
                    role="dialog"
                    aria-modal="true"
                    aria-label={`${project.name}工作区`}
                    className="h-full w-full max-w-6xl overflow-y-auto rounded-xl border border-[#30363d] bg-[#0d1117] p-4 shadow-2xl shadow-black/70 scrollbar-thin"
                  >
                    <div className="mx-auto max-w-5xl space-y-4">
                      <header className="rounded-xl border border-[#30363d] bg-[#111820] p-4">
                        <h2 className="text-sm font-semibold">项目配置</h2>
                        <p className="mt-1 break-all text-xs text-gray-500">
                          当前项目：{project.name} · {binding?.path ?? "未绑定本机目录"}
                        </p>
                      </header>
                      <section className="rounded-xl border border-[#30363d] bg-[#111820] p-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="flex min-w-64 flex-1 items-center gap-2 rounded-lg border border-[#30363d] bg-[#0d1117] px-3">
                            <Search size={13} className="text-gray-600" />
                            <input value={projectSearch} onChange={(event) => setProjectSearch(event.target.value)} placeholder="搜索项目、分组、标签或本机路径" className="min-w-0 flex-1 bg-transparent py-2 text-xs outline-none" />
                          </label>
                          <button onClick={() => setPendingProjectAction("create")} disabled={agentState === "checking" || scanning} className="flex items-center gap-1.5 rounded-lg border border-blue-500/30 px-3 py-2 text-xs text-blue-300 disabled:opacity-40"><FolderOpen size={13} />新建本地项目</button>
                          <button onClick={() => setPendingProjectAction("import")} disabled={agentState !== "ready" || (!canBrowseDirectories && !canUseSystemPicker) || scanning} className="flex items-center gap-1.5 rounded-lg border border-green-500/30 px-3 py-2 text-xs text-green-300 disabled:opacity-40"><FolderSearch size={13} />导入已有项目</button>
                          <button onClick={addManualProject} className="flex items-center gap-1.5 rounded-lg border border-[#30363d] px-3 py-2 text-xs text-gray-300"><Plus size={13} />新建空白档案</button>
                          <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#30363d] px-3 py-2 text-xs text-gray-300"><FileUp size={13} />导入 JSON 档案<input aria-label="导入 JSON 档案" type="file" accept="application/json,.json" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importProject(file); event.currentTarget.value = ""; }} /></label>
                        </div>
                        <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                          {projects.filter((item) => `${item.name} ${getProjectLocalBinding(item.id)?.path ?? ""} ${item.group ?? ""} ${item.tags.join(" ")}`.toLocaleLowerCase().includes(projectSearch.trim().toLocaleLowerCase())).map((item) => (
                            <button key={item.id} aria-label={`${item.name}${openProjectIds.includes(item.id) ? "已打开" : item.source?.kind === "local-directory" ? "本地" : "档案"}`} onClick={() => openProject(item)} className={`rounded-lg border p-3 text-left ${item.id === project.id ? "border-blue-500/40 bg-blue-500/10" : "border-[#30363d] bg-[#0d1117] hover:border-[#484f58]"}`}>
                              <b className="block truncate text-xs text-gray-200">{item.name}</b>
                              <small className="mt-1 block break-all text-[9px] text-gray-600">{getProjectLocalBinding(item.id)?.path ?? "未绑定本机目录"}</small>
                            </button>
                          ))}
                        </div>
                      </section>
                      <section className="rounded-xl border border-[#30363d] bg-[#111820] p-4">
                        <h3 className="mb-3 text-xs font-semibold text-gray-400">当前项目操作</h3>
                        <div className="grid gap-3 sm:grid-cols-2">
                        <button
                          aria-label="更新目录清单"
                          onClick={() => void rescanProject(project)}
                          disabled={!canBrowseDirectories && !canUseSystemPicker || scanning}
                          className="rounded-xl border border-blue-500/25 bg-blue-500/5 p-4 text-left disabled:opacity-40"
                        >
                          <b className="flex items-center gap-2 text-sm text-blue-200"><RefreshCw size={14} />更新目录清单</b>
                          <span className="mt-1 block text-xs text-gray-500">重新读取已授权目录；授权失效时引导重新选择。</span>
                        </button>
                        <button
                          aria-label="更换项目目录"
                          onClick={() => openImportBrowser(project)}
                          disabled={!canBrowseDirectories && !canUseSystemPicker || scanning}
                          className="rounded-xl border border-green-500/25 bg-green-500/5 p-4 text-left disabled:opacity-40"
                        >
                          <b className="text-sm text-green-200">更换项目目录</b>
                          <span className="mt-1 block text-xs text-gray-500">显式选择新目录并保留现有工程档案与历史证据。</span>
                        </button>
                        <button
                          aria-label="导出项目档案"
                          onClick={downloadProject}
                          className="rounded-xl border border-purple-500/25 bg-purple-500/5 p-4 text-left"
                        >
                          <b className="flex items-center gap-2 text-sm text-purple-200"><Download size={14} />导出项目档案</b>
                          <span className="mt-1 block text-xs text-gray-500">导出可迁移的版本化工程记录，不包含本机授权令牌。</span>
                        </button>
                        <button
                          aria-label="删除当前项目记录"
                          onClick={() => void removeProject()}
                          className="rounded-xl border border-red-500/25 bg-red-500/5 p-4 text-left"
                        >
                          <b className="text-sm text-red-200">删除当前项目记录</b>
                          <span className="mt-1 block text-xs text-gray-500">明确确认后删除档案并撤销本机目录绑定。</span>
                        </button>
                        </div>
                      </section>
                    </div>
                  </section>
                  </div>
                )}
                {tab === "details" && (
                  <>
                    <section className="grid gap-3 rounded-xl border border-[#30363d] bg-[#111820] p-3 md:grid-cols-2 xl:grid-cols-4">
                      <label className="text-[10px] text-gray-500">
                        工程名称
                        <input
                          value={project.name}
                          onChange={(event) =>
                            updateProject({ name: event.target.value })
                          }
                          className="field"
                        />
                      </label>
                      <label className="text-[10px] text-gray-500">
                        产品型号
                        <input
                          value={project.productModel}
                          onChange={(event) =>
                            updateProject({ productModel: event.target.value })
                          }
                          className="field"
                        />
                      </label>
                      <label className="text-[10px] text-gray-500">
                        芯片/模组
                        <input
                          value={project.chipModel}
                          onChange={(event) =>
                            updateProject({ chipModel: event.target.value })
                          }
                          className="field"
                        />
                      </label>
                      <label className="text-[10px] text-gray-500">
                        分组
                        <input
                          value={project.group ?? ""}
                          onChange={(event) =>
                            updateProject({ group: event.target.value })
                          }
                          className="field"
                        />
                      </label>
                      <label className="text-[10px] text-gray-500 xl:col-span-2">
                        标签
                        <input
                          value={project.tags.join(", ")}
                          onChange={(event) =>
                            updateProject({
                              tags: event.target.value
                                .split(",")
                                .map((value) => value.trim())
                                .filter(Boolean),
                            })
                          }
                          className="field"
                        />
                      </label>
                      <label className="text-[10px] text-gray-500 md:col-span-2">
                        工程说明
                        <input
                          value={project.description}
                          onChange={(event) =>
                            updateProject({ description: event.target.value })
                          }
                          className="field"
                        />
                      </label>
                    </section>
                    <section className="rounded-xl border border-[#30363d] bg-[#111820]">
                      <div className="flex items-center justify-between border-b border-[#30363d] p-3">
                        <div>
                          <h3 className="text-sm font-semibold">程序功能</h3>
                          <p className="text-[9px] text-gray-600">
                            保留程序用途、输入输出和源码证据；扫描结果不会自动冒充已验证功能。
                          </p>
                        </div>
                        <button
                          onClick={addFeature}
                          className="flex items-center gap-1 rounded border border-purple-500/30 px-2 py-1 text-[10px] text-purple-300"
                        >
                          <Plus size={10} />
                          添加功能
                        </button>
                      </div>
                      <div className="space-y-2 p-3">
                        {(project.features ?? []).map((feature) => (
                          <article
                            key={feature.id}
                            className="rounded border border-[#30363d] bg-[#0d1117] p-3"
                          >
                            <div className="grid gap-2 md:grid-cols-[1fr_140px_110px_auto]">
                              <input
                                value={feature.name}
                                onChange={(event) =>
                                  updateFeature(feature.id, {
                                    name: event.target.value,
                                  })
                                }
                                className="field"
                              />
                              <select
                                value={feature.source}
                                onChange={(event) =>
                                  updateFeature(feature.id, {
                                    source: event.target
                                      .value as ProjectFeature["source"],
                                  })
                                }
                                className="field"
                              >
                                <option value="user">用户填写</option>
                                <option value="project-document">
                                  项目文档
                                </option>
                                <option value="deterministic-analysis">
                                  确定性分析
                                </option>
                                <option value="imported">导入</option>
                                <option value="external-ai">外部 AI</option>
                              </select>
                              <select
                                value={feature.status}
                                onChange={(event) =>
                                  updateFeature(feature.id, {
                                    status: event.target
                                      .value as ProjectFeature["status"],
                                  })
                                }
                                className="field"
                              >
                                <option value="draft">草稿</option>
                                <option value="confirmed">已确认</option>
                                <option value="verified">已验证</option>
                              </select>
                              <button
                                onClick={() =>
                                  updateProject({
                                    features: (project.features ?? []).filter(
                                      (item) => item.id !== feature.id,
                                    ),
                                  })
                                }
                                className="text-red-400"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                            <textarea
                              value={feature.description}
                              onChange={(event) =>
                                updateFeature(feature.id, {
                                  description: event.target.value,
                                })
                              }
                              placeholder="功能描述、工作模式与能力边界"
                              className="field mt-2 min-h-16 resize-y"
                            />
                            <input
                              value={feature.relatedFiles.join(", ")}
                              onChange={(event) =>
                                updateFeature(feature.id, {
                                  relatedFiles: event.target.value
                                    .split(",")
                                    .map((item) => item.trim())
                                    .filter(Boolean),
                                })
                              }
                              placeholder="相关源码相对路径，逗号分隔"
                              className="field mt-2"
                            />
                          </article>
                        ))}
                        {!project.features?.length && (
                          <p className="py-5 text-center text-xs text-gray-600">
                            尚未记录程序功能
                          </p>
                        )}
                      </div>
                    </section>
                    <section className="rounded-xl border border-[#30363d] bg-[#111820]">
                      <div className="flex items-center justify-between border-b border-[#30363d] p-3">
                        <div>
                          <h3 className="text-sm font-semibold">
                            可选环境备注
                          </h3>
                          <p className="text-[9px] text-gray-600">
                            用于记录工程曾使用的软件和版本，不作为打开、分析或使用其他工具的前置条件。
                          </p>
                        </div>
                        <button
                          onClick={addRequirement}
                          className="flex items-center gap-1 rounded border border-blue-500/30 px-2 py-1 text-[10px] text-blue-300"
                        >
                          <Plus size={10} />
                          添加备注
                        </button>
                      </div>
                      <div className="space-y-2 p-3">
                        {(project.environmentRequirements ?? []).map(
                          (requirement) => (
                            <article
                              key={requirement.id}
                              className="grid gap-2 rounded border border-[#30363d] bg-[#0d1117] p-3 md:grid-cols-[1fr_1fr_140px_2fr_auto]"
                            >
                              <input
                                value={requirement.displayName}
                                onChange={(event) =>
                                  updateRequirement(requirement.id, {
                                    displayName: event.target.value,
                                  })
                                }
                                className="field"
                              />
                              <input
                                value={requirement.capabilityId}
                                onChange={(event) =>
                                  updateRequirement(requirement.id, {
                                    capabilityId: event.target.value,
                                  })
                                }
                                className="field"
                              />
                              <input
                                value={requirement.versionRange}
                                onChange={(event) =>
                                  updateRequirement(requirement.id, {
                                    versionRange: event.target.value,
                                  })
                                }
                                placeholder="版本范围"
                                className="field"
                              />
                              <input
                                value={requirement.evidence}
                                onChange={(event) =>
                                  updateRequirement(requirement.id, {
                                    evidence: event.target.value,
                                  })
                                }
                                placeholder="记录依据"
                                className="field"
                              />
                              <button
                                onClick={() =>
                                  updateProject({
                                    environmentRequirements: (
                                      project.environmentRequirements ?? []
                                    ).filter(
                                      (item) => item.id !== requirement.id,
                                    ),
                                  })
                                }
                                className="text-red-400"
                              >
                                <Trash2 size={13} />
                              </button>
                            </article>
                          ),
                        )}
                        {!project.environmentRequirements?.length && (
                          <p className="py-5 text-center text-xs text-gray-600">
                            尚未识别或记录环境备注
                          </p>
                        )}
                        <p className="flex items-center gap-1 text-[9px] text-gray-600">
                          <BadgeCheck size={11} className="text-green-500" />
                          本机安装路径和目录授权令牌不进入便携工程档案。
                        </p>
                      </div>
                    </section>
                  </>
                )}
              </div>
            </>
          )}
        </main>
        {pendingProjectAction && (
          <ProjectConstraintInstallPrompt
            action={pendingProjectAction}
            onContinue={continuePendingProjectAction}
            onCancel={() => setPendingProjectAction(null)}
          />
        )}
        {relocation && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="relocate-ai-title"
              className="w-full max-w-lg rounded-2xl border border-purple-500/30 bg-[#161b22] p-6"
            >
              <h2 id="relocate-ai-title" className="text-lg font-semibold">
                允许本机 AI 连接新目录？
              </h2>
              <p className="mt-2 break-all text-xs text-gray-300">
                {relocation.selection.path}
              </p>
              <p className="mt-2 text-xs leading-6 text-gray-400">
                允许后，EmbedKit 会自动连接本机 AI
                CLI。仅更换目录也会绑定并扫描目录，之后可在 AI 对话中手动连接。
              </p>
              <div className="mt-4 flex flex-wrap justify-end gap-2 text-xs">
                <button
                  type="button"
                  className="rounded border border-[#30363d] px-3 py-2"
                  onClick={() => {
                    const id = relocation.selection.selectionId;
                    setRelocation(null);
                    if (id) void revokeLocalPath(id).catch(() => undefined);
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="rounded border border-[#30363d] px-3 py-2"
                  onClick={() => {
                    setRelocation(null);
                    void scanDirectory(
                      relocation.selection,
                      relocation.target,
                      false,
                    );
                  }}
                >
                  仅更换目录
                </button>
                <button
                  type="button"
                  className="rounded bg-purple-600 px-3 py-2 text-white"
                  onClick={() => {
                    setRelocation(null);
                    void scanDirectory(
                      relocation.selection,
                      relocation.target,
                      true,
                    );
                  }}
                >
                  启用 AI 并更换目录
                </button>
              </div>
            </section>
          </div>
        )}
        {showImportBrowser && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="import-local-project-title"
              className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-green-500/30 bg-[#161b22] p-6 shadow-2xl"
            >
              <div>
                <h2
                  id="import-local-project-title"
                  className="text-lg font-semibold"
                >
                  {importTarget ? "更换项目目录" : "导入已有工程目录"}
                </h2>
                <p className="mt-1 text-xs text-gray-500">
                  {importTarget
                    ? "选择目录后确认是否自动连接本机 AI CLI。"
                    : prepareConstraints
                      ? "选择工程根目录后直接建立工程档案，并创建或更新 `.ai/MERGED_CONSTRAINTS.md`；不会扫描工程文件清单。"
                      : "选择工程根目录后直接建立工程档案；不会扫描目录内容，也不会安装或修改约束文档。"}
                </p>
              </div>
              <LocalDirectoryBrowser
                onSelect={(selected) => {
                  const target = importTarget ?? undefined;
                  setShowImportBrowser(false);
                  setImportTarget(null);
                  void acceptImportDirectory(selected, target);
                }}
                onCancel={() => {
                  setShowImportBrowser(false);
                  setImportTarget(null);
                  setMessage("已取消目录选择，未修改任何项目");
                }}
              />
              {message && (
                <p className="mt-3 rounded border border-yellow-500/20 bg-yellow-500/5 p-3 text-xs text-yellow-300">
                  {message}
                </p>
              )}
            </section>
          </div>
        )}
        {showCreate && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="create-local-project-title"
              className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-blue-500/30 bg-[#161b22] p-6 shadow-2xl"
            >
              <div className="flex flex-wrap items-start gap-4">
                <div className="min-w-0 flex-1">
                  <h2
                    id="create-local-project-title"
                    className="text-lg font-semibold"
                  >
                    新建本地工程
                  </h2>
                  <p className="mt-1 text-xs leading-5 text-gray-500">
                    {prepareConstraints
                      ? "选择本机父目录、确认完整目标路径，再创建工程并安装约束文档。"
                      : "选择本机父目录、确认完整目标路径，再创建不含约束文档的工程目录。"}
                  </p>
                </div>
                <label className="w-full text-xs text-gray-400 sm:w-80">
                  工程目录名
                  <input
                    autoFocus
                    value={projectName}
                    onChange={(event) => setProjectName(event.target.value)}
                    placeholder="例如 motor-controller"
                    maxLength={80}
                    className="field mt-1"
                  />
                </label>
              </div>
              <div className="mt-4 rounded-lg border border-[#30363d] bg-[#0d1117] p-3">
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <span className="text-[10px] text-gray-600">
                      本地父目录
                    </span>
                    <p
                      className={`mt-1 truncate text-xs ${projectParent?.path ? "text-green-300" : "text-gray-500"}`}
                      title={projectParent?.path}
                    >
                      {projectParent?.path ?? "请从下方目录浏览器选择"}
                    </p>
                  </div>
                  <button
                    onClick={() => {
                      if (!canBrowseDirectories) {
                        setMessage(
                          "Local Agent 不支持页面内目录浏览，请更新本地助手",
                        );
                        return;
                      }
                      setShowDirectoryBrowser((value) => !value);
                    }}
                    disabled={creating}
                    className="shrink-0 rounded border border-blue-500/30 px-3 py-2 text-xs text-blue-300 disabled:opacity-40"
                  >
                    {showDirectoryBrowser
                      ? "收起目录"
                      : projectParent
                        ? "重新选择"
                        : "展开目录"}
                  </button>
                </div>
                {projectParent?.path && projectName.trim() ? (
                  <p className="mt-2 border-t border-[#30363d] pt-2 text-xs text-gray-500">
                    将创建：
                    <span className="font-mono text-blue-300">
                      {displayProjectPath(
                        projectParent.path,
                        projectName.trim(),
                      )}
                    </span>
                  </p>
                ) : null}
              </div>
              {showDirectoryBrowser && (
                <LocalDirectoryBrowser
                  onSelect={acceptProjectParent}
                  onCancel={() => setShowDirectoryBrowser(false)}
                />
              )}
              {message && (
                <p className="mt-3 rounded border border-yellow-500/20 bg-yellow-500/5 p-3 text-xs text-yellow-300">
                  {message}
                </p>
              )}
              <div className="mt-5 flex justify-end gap-3">
                <button
                  onClick={() => void closeLocalProjectDialog()}
                  disabled={creating}
                  className="rounded-lg border border-[#30363d] px-4 py-2.5 text-xs text-gray-400 disabled:opacity-40"
                >
                  取消
                </button>
                <button
                  onClick={() => void createLocalProject()}
                  disabled={
                    creating ||
                    !projectName.trim() ||
                    !projectParent?.selectionId
                  }
                  className="rounded-lg bg-blue-600 px-5 py-2.5 text-xs font-semibold text-white disabled:opacity-40"
                >
                  {creating ? "正在创建…" : "创建本地工程"}
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
