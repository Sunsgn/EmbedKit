import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import EngineeringProjectsPage from "./EngineeringProjectsPage";
import {
  deleteEngineeringProject,
  listEngineeringProjects,
  saveEngineeringProject,
  updateEngineeringProject,
} from "../services/productStorage";
import { getAgentStatus } from "../services/agentClient";
import { revokeLocalPath, selectLocalDirectory } from "../services/localFiles";
import {
  createProjectBinding,
  revokeProjectBinding,
  scanBoundProject,
  scanSelectedProject,
} from "../services/projectScan";
import { getConstraintHubStatus } from "../services/constraintHub";
import { createEngineeringProjectArchive } from "../features/project/engineeringProjectArchive";
import { createEngineeringProject } from "../types/product";
import {
  createProjectDirectory,
  rollbackProjectDirectory,
} from "../services/projectDirectory";
import {
  installProjectConstraints,
  rollbackProjectConstraints,
} from "../services/projectConstraints";
import { createAiCliSession, listAiCliTools } from "../services/aiCli";
import { saveProjectLocalBinding } from "../services/projectLocalBindings";

vi.mock("../services/productStorage", () => ({
  deleteEngineeringProject: vi.fn(),
  listEngineeringProjects: vi.fn(),
  saveEngineeringProject: vi.fn(),
  updateEngineeringProject: vi.fn(),
}));
vi.mock("../services/agentClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/agentClient")>()),
  getAgentStatus: vi.fn(),
}));
vi.mock("../services/localFiles", () => ({
  revokeLocalPath: vi.fn(),
  selectLocalDirectory: vi.fn(),
}));
vi.mock("../services/projectScan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/projectScan")>()),
  createProjectBinding: vi.fn(),
  revokeProjectBinding: vi.fn(),
  scanBoundProject: vi.fn(),
  scanSelectedProject: vi.fn(),
}));
vi.mock("../services/constraintHub", () => ({
  getConstraintHubStatus: vi.fn(),
}));
vi.mock("../services/projectDirectory", () => ({
  createProjectDirectory: vi.fn(),
  rollbackProjectDirectory: vi.fn(),
}));
vi.mock("../services/projectConstraints", () => ({
  installProjectConstraints: vi.fn(),
  rollbackProjectConstraints: vi.fn(),
}));
vi.mock("../services/aiCli", () => ({
  listAiCliTools: vi.fn(() =>
    Promise.resolve({
      schemaVersion: 1,
      tools: [
        {
          id: "codex",
          name: "Codex CLI",
          available: true,
          version: "codex 1.0",
        },
      ],
    }),
  ),
  createAiCliSession: vi.fn(),
  sendAiCliMessage: vi.fn(),
  cancelAiCliMessage: vi.fn(),
  closeAiCliSession: vi.fn(),
}));
vi.mock("../components/LocalDirectoryBrowser", () => ({
  default: ({ onSelect }: { onSelect: (selection: object) => void }) => (
    <button
      onClick={() =>
        onSelect({
          cancelled: false,
          kind: "directory",
          path: "D:\\projects",
          displayPath: "D:\\projects",
          name: "projects",
          selectionId: "parent-1",
          modifiedAt: "",
          expiresAt: "",
        })
      }
    >
      测试选择目录
    </button>
  ),
}));

const renderPage = (entry = "/") =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <EngineeringProjectsPage />
    </MemoryRouter>,
  );
const confirmConstraintInstall = async () =>
  fireEvent.click(await screen.findByRole("button", { name: "安装嵌入式约束并继续" }));
const project = {
  schemaVersion: 4 as const,
  id: "project-1",
  name: "控制器工程",
  productModel: "EK-1",
  chipModel: "Generic MCU",
  description: "",
  tags: [],
  features: [],
  environmentRequirements: [],
  resourceLinks: [],
  source: { kind: "manual" as const, displayName: "" },
  createdAt: "",
  updatedAt: "2026-10-15T00:00:00.000Z",
};
const secondProject = { ...project, id: "project-2", name: "传感器工程" };
const accessScan = (rootName = "firmware", inventory = {}) => ({
  schemaVersion: 3 as const,
  scanPurpose: "project-access-inventory" as const,
  rootName,
  durationMs: 4,
  inventory: {
    scannedAt: "2026-12-08T00:00:00.000Z",
    fileCount: 2,
    directoryCount: 1,
    sourceFileCount: 1,
    configFileCount: 1,
    artifactCount: 0,
    maxFiles: 5000,
    maxDepth: 12,
    truncated: false,
    entries: Array(),
    warnings: Array(),
    ...inventory,
  },
  artifacts: Array(),
});

describe("EngineeringProjectsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.mocked(listEngineeringProjects).mockResolvedValue([project]);
    vi.mocked(saveEngineeringProject).mockResolvedValue();
    vi.mocked(getAgentStatus).mockResolvedValue({
      available: true,
      name: "Agent",
      version: "1",
      protocolVersion: 1,
      uptimeSeconds: 1,
      capabilities: [
        "project-scan",
        "project-scan-extended",
        "project-binding",
        "project-create",
        "project-constraint-install",
        "local-directory-browser",
        "constraint-hub-readonly-diagnostics",
        "ai-cli",
      ],
      serialSessions: 0,
      networkSessions: 0,
      buildJobs: 0,
    });
    vi.mocked(getConstraintHubStatus).mockResolvedValue({
      schemaVersion: 1,
      available: true,
      enabled: false,
      mode: "disabled",
      readOnly: true,
      formalRelease: false,
      projectWrites: false,
      health: "not-run",
      packageStore: {
        schemaVersion: 1,
        state: "ready",
        releaseCount: 0,
        activeRuntimeBundleSha256: null,
        releases: [],
      },
    });
    vi.mocked(revokeLocalPath).mockResolvedValue({ revoked: true });
    vi.mocked(selectLocalDirectory).mockResolvedValue({
      cancelled: true,
      kind: "directory",
    });
    vi.mocked(createProjectBinding).mockResolvedValue({
      schemaVersion: 1,
      bindingId: "binding-1",
      displayName: "projects",
      verifiedAt: "2026-12-01T00:00:00.000Z",
    });
    vi.mocked(revokeProjectBinding).mockResolvedValue({ revoked: true });
    vi.mocked(rollbackProjectDirectory).mockResolvedValue({ rolledBack: true });
    vi.mocked(installProjectConstraints).mockResolvedValue({
      schemaVersion: 1,
      operationId: "constraint-op-1",
      packageDigest: "a".repeat(64),
      installedAt: "2026-12-01T00:00:00.000Z",
      createdFiles: 67,
      updatedEntries: 0,
      unchangedFiles: 0,
    });
    vi.mocked(rollbackProjectConstraints).mockResolvedValue({
      rolledBack: true,
    });
  });

  it("shows layered project access and keeps descriptive fields in details", async () => {
    renderPage();
    await screen.findByRole("region", { name: "工程 AI 命令行对话" });
    const projectCenterMenu = screen.getByRole("button", {
      name: "工程中心菜单",
    });
    expect(projectCenterMenu).toHaveClass("text-black");
    fireEvent.click(projectCenterMenu);
    fireEvent.click(screen.getByRole("button", { name: "项目" }));
    expect(screen.getByRole("button", { name: "项目" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByRole("button", { name: "新建空白档案" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "项目概览" }));
    expect(
      screen.getByRole("region", { name: "工程接入分层" }),
    ).toHaveTextContent("AI 按当前任务加载专业规则");
    expect(screen.getByRole("region", { name: "AI 约束接入" })).toBeVisible();
    expect(
      screen.queryByRole("dialog", { name: "控制器工程工作区" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "自动巡检" }));
    expect(
      screen.getByRole("dialog", { name: "控制器工程工作区" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "关闭项目工作区" }));
    expect(
      screen.getByRole("region", { name: "工程 AI 命令行对话" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "说明与备注" }));
    expect(screen.getByDisplayValue("控制器工程")).toBeVisible();
    expect(screen.getByText("程序功能")).toBeVisible();
    expect(screen.getByText("可选环境备注")).toBeVisible();
    expect(screen.queryByText("测试设备")).not.toBeInTheDocument();
    expect(screen.queryByText("通道配置")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目配置" }));
    expect(
      screen.getByRole("region", { name: "项目配置工作区" }),
    ).toBeVisible();
    expect(
      screen.getByRole("dialog", { name: "控制器工程工作区" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: /更新目录清单/ })).toBeVisible();
  });

  it("does not present legacy EDA and BOM scan data as current import capability", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([
      {
        ...project,
        recognition: {
          projectTypes: ["电子硬件 / EDA 工程"],
          frameworks: Array(),
          ides: Array(),
          edaTools: ["KiCad", "Altium Designer"],
          toolchains: Array(),
          buildSystems: Array(),
          chipCandidates: Array(),
          designArtifacts: ["BOM"],
          categoryConfidence: {
            projectTypes: 1,
            edaTools: 1,
            designArtifacts: 0.65,
          },
          confidence: 1,
          evidence: Array(),
          unknowns: Array(),
        },
        inventory: {
          scannedAt: "2026-12-08T00:00:00.000Z",
          fileCount: 6,
          directoryCount: 2,
          sourceFileCount: 0,
          configFileCount: 0,
          designFileCount: 4,
          bomFileCount: 2,
          artifactCount: 0,
          maxFiles: 5000,
          maxDepth: 12,
          truncated: false,
          excludedDirectoryCount: 3,
          excludedDirectories: [
            { path: ".ai-work", reason: "AI 工具运行目录" },
          ],
          entries: Array(),
          warnings: Array(),
        },
        scanMetadata: {
          schemaVersion: 2,
          scannerVersion: 2,
          recognitionRuleVersion: 2,
          adapterVersions: { "eda.kicad": "1.0.0", "eda.altium": "1.0.0" },
          scanFingerprint: "a".repeat(64),
        },
        designAnalyses: [
          {
            adapterId: "eda.kicad",
            adapterVersion: "1.0.0",
            path: "board/main.kicad_pcb",
            status: "PASS",
            kind: "kicad-pcb",
            summary: { footprintCount: 12 },
            warnings: Array(),
          },
        ],
      },
    ]);
    renderPage();
    await screen.findByRole("region", { name: "工程 AI 命令行对话" });
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目概览" }));

    const layering = screen.getByRole("region", { name: "工程接入分层" });
    expect(layering).toHaveTextContent(
      "基础清单已排除 3 个运行、缓存或元数据目录",
    );
    expect(layering).toHaveTextContent(
      "BOM、EDA、固件和源码分析不在导入时自动运行",
    );
    expect(
      screen.queryByRole("region", { name: "EDA 与 BOM 解析结果" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("工程识别结果")).not.toBeInTheDocument();
  });

  it("keeps project analysis in the existing AI CLI workspace", async () => {
    renderPage();
    await screen.findAllByText("控制器工程");
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目概览" }));

    expect(
      screen.queryByRole("button", { name: /工程分析/ }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /本机 AI 命令行/ }));
    expect(
      screen.getByRole("region", { name: "工程 AI 命令行对话" }),
    ).toBeVisible();
  });

  it("opens the requested project in the AI CLI workspace for legacy deep links", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([
      project,
      secondProject,
    ]);
    renderPage("/engineering?projectId=project-2");

    await screen.findByRole("region", { name: "工程 AI 命令行对话" });
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目概览" }));
    expect(screen.getByRole("heading", { name: "传感器工程" })).toBeVisible();
  });

  it("uses AI Assistant settings without exposing duplicate project configuration", async () => {
    renderPage();
    await screen.findAllByText("控制器工程");

    expect(
      screen.getByRole("region", { name: "工程 AI 命令行对话" }),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "打开 AI CLI 设置" }),
    );
    expect(
      screen.getByRole("dialog", { name: "AI CLI 会话上下文" }),
    ).toHaveTextContent("工程中心只管理当前会话使用的项目路径");
    expect(
      screen.getByRole("button", { name: "前往 AI 助手设置" }),
    ).toBeVisible();
    expect(screen.queryByLabelText("AI CLI 工程权限")).not.toBeVisible();
    expect(
      screen.queryByLabelText("AI CLI 无输出超时（分钟）"),
    ).not.toBeVisible();
    expect(screen.queryByLabelText("AI CLI 认证")).not.toBeVisible();
    expect(
      await screen.findByRole("status", { name: "工程中心当前 AI 配置" }),
    ).toHaveTextContent("Codex CLI");
    expect(
      screen.getByRole("button", { name: "去 AI 助手设置" }),
    ).toHaveTextContent("设置");
    expect(listAiCliTools).toHaveBeenCalledTimes(1);
  });

  it("switches the active CLI inside engineering without opening AI Assistant", async () => {
    vi.mocked(listAiCliTools).mockResolvedValueOnce({
      schemaVersion: 1,
      tools: [
        { id: "codex", name: "Codex CLI", available: true, version: "1" },
        { id: "opencode", name: "OpenCode CLI", available: true, version: "1" },
      ],
    });
    renderPage("/engineering?projectId=project-1");

    const selector = await screen.findByRole("combobox", {
      name: "工程中心 AI CLI",
    });
    fireEvent.change(selector, { target: { value: "opencode" } });

    expect(selector).toHaveValue("opencode");
    expect(
      screen.getByRole("region", { name: "工程 AI 命令行对话" }),
    ).toBeVisible();
    expect(screen.queryByRole("heading", { name: "AI 设置" })).not.toBeInTheDocument();
  });

  it.skip("re-detects local AI tools from the legacy project settings", async () => {
    vi.mocked(listAiCliTools)
      .mockResolvedValueOnce({ schemaVersion: 1, tools: [] })
      .mockResolvedValueOnce({
        schemaVersion: 1,
        tools: [
          {
            id: "claude",
            name: "Claude Code CLI",
            available: true,
            version: "2.1.323",
          },
        ],
      });
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "AI 工具选择" })).toHaveValue(
        "",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "重新检测本机 AI" }));
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "AI 工具选择" })).toHaveValue(
        "claude",
      ),
    );
    expect(
      await screen.findByText(/已检测到 Claude Code CLI 2\.1\.323/),
    ).toBeVisible();
    expect(listAiCliTools).toHaveBeenCalledTimes(2);
  });

  it.skip("shows the detected configured model in the legacy editable field", async () => {
    vi.mocked(listAiCliTools).mockResolvedValueOnce({
      schemaVersion: 1,
      tools: [
        {
          id: "codex",
          name: "Codex CLI",
          available: true,
          version: "1",
          configuredModel: "configured-model",
        },
      ],
    });
    renderPage();
    const model = await screen.findByPlaceholderText("configured-model");
    expect(model).toHaveValue("");
    expect(model).toHaveAccessibleName("AI 具体模型");
  });

  it.skip("prioritizes session evidence in the legacy editable field", async () => {
    vi.mocked(listAiCliTools).mockResolvedValueOnce({
      schemaVersion: 1,
      tools: [
        {
          id: "codex",
          name: "Codex CLI",
          available: true,
          version: "1",
          configuredModel: "configured-model",
        },
      ],
    });
    vi.mocked(createAiCliSession).mockResolvedValueOnce({
      id: "session-1",
      toolId: "codex",
      toolName: "Codex CLI",
      actualModel: "used-model",
      state: "ready",
      turnCount: 1,
      createdAt: "",
      updatedAt: "",
      expiresAt: "",
    });
    localStorage.setItem(
      "embedkit.project-local-bindings",
      JSON.stringify([
        {
          projectId: project.id,
          path: "D:/firmware",
          bindingId: "binding-first",
          verifiedAt: "",
        },
      ]),
    );
    renderPage();
    const model = await screen.findByPlaceholderText("used-model");
    expect(model).toHaveValue("");
  });

  it.skip("keeps the last detected tool in the legacy project settings", async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "AI 工具选择" })).toHaveValue(
        "codex",
      ),
    );
    const model = screen.getByRole("textbox", { name: "AI 具体模型" });
    fireEvent.change(model, { target: { value: "vendor/model-stable" } });
    fireEvent.blur(model);
    vi.mocked(listAiCliTools).mockRejectedValueOnce(new Error("probe timeout"));
    fireEvent.click(screen.getByRole("button", { name: "重新检测本机 AI" }));

    expect(
      await screen.findByText(/检测失败，已保留上次成功结果：probe timeout/),
    ).toBeVisible();
    expect(screen.getByRole("combobox", { name: "AI 工具选择" })).toHaveValue(
      "codex",
    );
    expect(screen.getByRole("textbox", { name: "AI 具体模型" })).toHaveValue(
      "vendor/model-stable",
    );
  });

  it.skip("restores the selected CLI tool in the legacy project settings", async () => {
    localStorage.setItem(
      "embedkit.ai-cli.preferences.v4",
      JSON.stringify({
        schemaVersion: 4,
        idleTimeoutMinutes: 30,
        accessMode: "elevated",
        toolId: "claude",
        models: { claude: "vendor/claude-stable" },
      }),
    );
    vi.mocked(listAiCliTools).mockResolvedValueOnce({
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
    renderPage();

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "AI 工具选择" })).toHaveValue(
        "claude",
      ),
    );
    expect(screen.getByRole("textbox", { name: "AI 具体模型" })).toHaveValue(
      "vendor/claude-stable",
    );
  });

  it.skip("persists model selection from the legacy project settings", async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "AI 工具选择" })).toHaveValue(
        "codex",
      ),
    );
    const model = screen.getByRole("textbox", { name: "AI 具体模型" });
    fireEvent.change(model, { target: { value: "vendor/model-2" } });
    fireEvent.blur(model);
    expect(
      await screen.findByText(/模型已切换为 vendor\/model-2/),
    ).toBeVisible();
    expect(
      JSON.parse(localStorage.getItem("embedkit.ai-cli.preferences.v4") || "{}")
        .models,
    ).toEqual({ codex: "vendor/model-2" });
  });

  it("opens multiple projects as persistent workspace tabs", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([
      project,
      secondProject,
    ]);
    renderPage();
    await screen.findByRole("navigation", { name: "已打开项目" });
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目" }));
    fireEvent.click(screen.getByRole("button", { name: "传感器工程档案" }));
    expect(
      await screen.findAllByRole("region", { name: "工程 AI 命令行对话" }),
    ).toHaveLength(2);
    const switchedWorkspace = screen.getByRole("dialog", {
      name: "传感器工程工作区",
    });
    expect(switchedWorkspace).toBeVisible();
    expect(switchedWorkspace.parentElement).toHaveClass("fixed", "inset-0");
    expect(switchedWorkspace.parentElement).toHaveClass("max-w-none");
    expect(switchedWorkspace.parentElement).toHaveClass("lg:left-64");
    const tabs = screen.getByRole("navigation", { name: "已打开项目" });
    expect(
      within(tabs).getByRole("button", { name: "控制器工程" }),
    ).toBeVisible();
    expect(
      within(tabs).getByRole("button", { name: "传感器工程" }),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        JSON.parse(
          localStorage.getItem("embedkit.engineering-workspace.v1") || "{}",
        ).openProjectIds,
      ).toEqual(["project-1", "project-2"]),
    );
  });

  it("shows the bound directory after each project name in the project menu", async () => {
    saveProjectLocalBinding({ projectId: project.id, path: "D:\\projects\\controller", bindingId: "binding-1", verifiedAt: "2026-12-14T00:00:00.000Z" });
    renderPage();
    await screen.findByRole("navigation", { name: "已打开项目" });
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目" }));
    expect(screen.getByText("D:\\projects\\controller")).toBeVisible();
  });

  it("does not create a fake default project when storage is empty", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("从本地工程开始")).toBeVisible();
    expect(saveEngineeringProject).not.toHaveBeenCalled();
  });

  it("imports and binds a real local project without scanning or persisting an absolute path", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([]);
    vi.mocked(scanBoundProject).mockResolvedValue(accessScan());
    renderPage();
    await screen.findByText("从本地工程开始");
    const button = screen.getByRole("button", { name: "导入已有工程目录" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await confirmConstraintInstall();
    fireEvent.click(
      await screen.findByRole("button", { name: "测试选择目录" }),
    );
    await waitFor(() => expect(saveEngineeringProject).toHaveBeenCalled());
    const saved = vi.mocked(saveEngineeringProject).mock.calls[0][0];
    expect(saved).toMatchObject({
      name: "projects",
      schemaVersion: 5,
      source: { kind: "local-directory", displayName: "projects" },
      constraintIntent: {
        schema: "embedkit.constraint-integration-intent",
        releasePolicy: "formal-only",
      },
    });
    expect(saved).not.toHaveProperty("recognition");
    expect(saved).not.toHaveProperty("designAnalyses");
    expect(JSON.stringify(saved)).not.toContain("D:\\firmware");
    expect(createProjectBinding).toHaveBeenCalledWith("parent-1");
    expect(scanBoundProject).not.toHaveBeenCalled();
    expect(scanSelectedProject).not.toHaveBeenCalled();
    expect(revokeLocalPath).toHaveBeenCalledWith("parent-1");
    expect(installProjectConstraints).toHaveBeenCalledWith("parent-1", "embedded");
    expect(saved).not.toHaveProperty("inventory");
  });

  it("imports without installing constraints when the popup choice skips installation", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue(Array());
    vi.mocked(scanBoundProject).mockResolvedValue(accessScan("plain-firmware"));
    renderPage();
    await screen.findByText("从本地工程开始");
    const button = screen.getByRole("button", { name: "导入已有工程目录" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    fireEvent.click(
      await screen.findByRole("button", { name: "不安装并继续" }),
    );
    expect(await screen.findByText(/不会安装或修改约束文档/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "测试选择目录" }));

    await waitFor(() => expect(saveEngineeringProject).toHaveBeenCalled());
    expect(
      vi.mocked(saveEngineeringProject).mock.calls[0][0],
    ).not.toHaveProperty("constraintIntent");
    expect(installProjectConstraints).not.toHaveBeenCalled();
  });

  it("keeps the imported project when optional constraint installation conflicts", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([]);
    vi.mocked(scanBoundProject).mockResolvedValue(
      accessScan("existing-firmware"),
    );
    vi.mocked(installProjectConstraints).mockRejectedValueOnce(
      new Error(
        "Existing EmbedKit managed block differs from the supported version",
      ),
    );
    renderPage();
    await screen.findByText("从本地工程开始");
    const button = screen.getByRole("button", { name: "导入已有工程目录" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await confirmConstraintInstall();
    fireEvent.click(
      await screen.findByRole("button", { name: "测试选择目录" }),
    );
    await waitFor(() =>
      expect(saveEngineeringProject).toHaveBeenCalledWith(
        expect.objectContaining({ name: "projects" }),
      ),
    );
    expect(
      await screen.findByText(
        /工程目录已导入；约束文档未安装：Existing EmbedKit managed block differs/,
      ),
    ).toBeVisible();
    expect(revokeProjectBinding).not.toHaveBeenCalledWith("binding-1");
    expect(
      JSON.parse(
        localStorage.getItem("embedkit.project-local-bindings") || "[]",
      ),
    ).toEqual([
      expect.objectContaining({
        projectId: expect.any(String),
        bindingId: "binding-1",
        path: "D:\\projects",
      }),
    ]);
  });

  it("falls back to the system directory picker when an older connected Agent lacks the in-page browser", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([]);
    vi.mocked(getAgentStatus).mockResolvedValue({
      available: true,
      name: "Agent",
      version: "1.1.1",
      protocolVersion: 1,
      uptimeSeconds: 1,
      capabilities: ["project-scan", "local-picker"],
      serialSessions: 0,
      networkSessions: 0,
      buildJobs: 0,
    });
    vi.mocked(selectLocalDirectory).mockResolvedValue({
      cancelled: false,
      kind: "directory",
      path: "D:\\legacy-project",
      name: "legacy-project",
      selectionId: "legacy-selection",
    });
    vi.mocked(scanSelectedProject).mockResolvedValue({
      ...accessScan("legacy-project"),
      schemaVersion: 1,
      scanPurpose: undefined,
      recognition: {
        projectTypes: ["通用嵌入式源码工程"],
        frameworks: Array(),
        ides: Array(),
        toolchains: Array(),
        buildSystems: ["CMake"],
        chipCandidates: Array(),
        confidence: 1,
        evidence: Array(),
        unknowns: Array(),
      },
    });
    renderPage();
    await screen.findByText("从本地工程开始");
    const importButton = screen.getByRole("button", {
      name: "导入已有工程目录",
    });
    await waitFor(() => expect(importButton).toBeEnabled());
    fireEvent.click(importButton);
    await confirmConstraintInstall();
    await waitFor(() => expect(selectLocalDirectory).toHaveBeenCalledOnce());
    await waitFor(() => expect(saveEngineeringProject).toHaveBeenCalled());
    expect(scanSelectedProject).not.toHaveBeenCalled();
    expect(createProjectBinding).not.toHaveBeenCalled();
    expect(await screen.findByText(/工程目录已导入/)).toBeVisible();
    expect(
      vi.mocked(saveEngineeringProject).mock.calls[0][0],
    ).not.toHaveProperty("recognition");
    expect(
      vi.mocked(saveEngineeringProject).mock.calls[0][0],
    ).not.toHaveProperty("inventory");
  });

  it("explains that local directory creation needs a newer Agent instead of silently disabling the action", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([]);
    vi.mocked(getAgentStatus).mockResolvedValue({
      available: true,
      name: "Agent",
      version: "1.1.1",
      protocolVersion: 1,
      uptimeSeconds: 1,
      capabilities: ["project-scan", "local-picker"],
      serialSessions: 0,
      networkSessions: 0,
      buildJobs: 0,
    });
    renderPage();
    await screen.findByText("从本地工程开始");
    const createButton = screen.getByRole("button", { name: "新建本地工程" });
    await waitFor(() => expect(createButton).toBeEnabled());
    fireEvent.click(createButton);
    await confirmConstraintInstall();
    expect(
      await screen.findByText(/版本过旧，不能安全创建本地目录/),
    ).toBeVisible();
    expect(
      screen.queryByRole("dialog", { name: "新建本地工程" }),
    ).not.toBeInTheDocument();
  });

  it("rescans an authorized project without reopening the directory browser", async () => {
    localStorage.setItem(
      "embedkit.project-local-bindings",
      JSON.stringify([
        {
          projectId: project.id,
          path: "D:\\firmware",
          bindingId: "binding-existing",
          verifiedAt: "2026-12-01T00:00:00.000Z",
        },
      ]),
    );
    vi.mocked(scanBoundProject).mockResolvedValue(accessScan());
    renderPage();
    await screen.findAllByText("控制器工程");
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目" }));
    fireEvent.click(screen.getByRole("button", { name: "更新目录清单" }));
    await waitFor(() =>
      expect(scanBoundProject).toHaveBeenCalledWith(
        "binding-existing",
        "standard",
      ),
    );
    expect(
      screen.queryByRole("dialog", { name: "导入已有工程目录" }),
    ).not.toBeInTheDocument();
  });

  it("opens explicit relocation when a saved directory binding is stale", async () => {
    localStorage.setItem(
      "embedkit.project-local-bindings",
      JSON.stringify([
        {
          projectId: project.id,
          path: "D:\\pcbcs",
          bindingId: "binding-stale",
          verifiedAt: "2026-12-01T00:00:00.000Z",
        },
      ]),
    );
    vi.mocked(scanBoundProject).mockRejectedValueOnce(
      Object.assign(new Error("工程目录授权不存在"), {
        code: "PROJECT_BINDING_MISSING",
      }),
    );
    renderPage();
    await screen.findAllByText("控制器工程");
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目" }));
    fireEvent.click(screen.getByRole("button", { name: "更新目录清单" }));

    expect(
      await screen.findByRole("dialog", { name: "更换项目目录" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        "原目录授权已失效，请重新选择当前工程目录；确认前不会修改工程档案",
      ),
    ).toBeVisible();
    expect(updateEngineeringProject).not.toHaveBeenCalled();
  });

  it("loads saved projects without scanning bound directories", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([
      project,
      secondProject,
    ]);
    localStorage.setItem(
      "embedkit.project-local-bindings",
      JSON.stringify([
        {
          projectId: project.id,
          path: "D:/firmware",
          bindingId: "binding-first",
          verifiedAt: "",
        },
        {
          projectId: secondProject.id,
          path: "D:/other",
          bindingId: "binding-second",
          verifiedAt: "",
        },
      ]),
    );
    renderPage();
    expect((await screen.findAllByText(/控制器工程/)).length).toBeGreaterThan(
      0,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(scanBoundProject).not.toHaveBeenCalled();
    expect(updateEngineeringProject).not.toHaveBeenCalled();
  });

  it.skip("automatically refreshes saved directory bindings when the workspace opens", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([
      project,
      secondProject,
    ]);
    localStorage.setItem(
      "embedkit.project-local-bindings",
      JSON.stringify([
        {
          projectId: project.id,
          path: "D:/firmware",
          bindingId: "binding-first",
          verifiedAt: "",
        },
        {
          projectId: secondProject.id,
          path: "D:/other",
          bindingId: "binding-second",
          verifiedAt: "",
        },
      ]),
    );
    vi.mocked(scanBoundProject).mockResolvedValue(accessScan());
    vi.mocked(updateEngineeringProject).mockImplementation(async (id, update) =>
      update({
        ...(id === project.id ? project : secondProject),
        description: "已保存的工程说明",
      }),
    );
    renderPage();
    expect(await screen.findByText("目录清单已自动更新")).toBeVisible();
    await waitFor(() =>
      expect(updateEngineeringProject).toHaveBeenCalledTimes(2),
    );
    expect(scanBoundProject).toHaveBeenNthCalledWith(
      1,
      "binding-first",
      "standard",
    );
    expect(scanBoundProject).toHaveBeenNthCalledWith(
      2,
      "binding-second",
      "standard",
    );
    expect(createProjectBinding).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.skip("keeps the previous inventory if the startup binding is missing", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([
      { ...project, inventory: accessScan().inventory },
    ]);
    localStorage.setItem(
      "embedkit.project-local-bindings",
      JSON.stringify([
        {
          projectId: project.id,
          path: "D:/firmware",
          bindingId: "missing-binding",
          verifiedAt: "",
        },
      ]),
    );
    vi.mocked(scanBoundProject).mockRejectedValueOnce(
      new Error("PROJECT_BINDING_MISSING"),
    );
    renderPage();
    expect(
      await screen.findByText(/目录清单自动更新失败：PROJECT_BINDING_MISSING/),
    ).toBeVisible();
    expect(updateEngineeringProject).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each([
    { choice: "仅更换目录", autoConnectAi: false },
    { choice: "启用 AI 并更换目录", autoConnectAi: true },
  ])(
    "relocates an existing project with $choice",
    async ({ choice, autoConnectAi }) => {
      const constraintInstallation = {
        packageDigest: "b".repeat(64),
        installedAt: "2026-12-01T00:00:00.000Z",
        createdFiles: 67,
        updatedEntries: 1,
      };
      localStorage.setItem(
        "embedkit.project-local-bindings",
        JSON.stringify([
          {
            projectId: project.id,
            path: "D:\\old-firmware",
            bindingId: "binding-existing",
            verifiedAt: "2026-12-01T00:00:00.000Z",
            constraintInstallation,
          },
        ]),
      );
      vi.mocked(scanBoundProject).mockResolvedValue(accessScan());
      renderPage();
      await screen.findAllByText("控制器工程");
      fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
      fireEvent.click(screen.getByRole("button", { name: "项目" }));
      fireEvent.click(screen.getByRole("button", { name: "更换项目目录" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "测试选择目录" }),
      );
      const prompt = await screen.findByRole("dialog", {
        name: "允许本机 AI 连接新目录？",
      });
      expect(prompt).toHaveTextContent(String.raw`D:\projects`);
      expect(createProjectBinding).not.toHaveBeenCalled();
      fireEvent.click(within(prompt).getByRole("button", { name: choice }));
      await waitFor(() => expect(saveEngineeringProject).toHaveBeenCalled());
      expect(installProjectConstraints).not.toHaveBeenCalled();
      expect(rollbackProjectConstraints).not.toHaveBeenCalled();
      expect(revokeProjectBinding).toHaveBeenCalledWith("binding-existing");
      expect(
        JSON.parse(
          localStorage.getItem("embedkit.project-local-bindings") || "",
        ),
      ).toEqual([
        expect.objectContaining({
          projectId: project.id,
          path: "D:\\projects",
          bindingId: "binding-1",
          autoConnectAi,
          constraintInstallation,
        }),
      ]);
      expect(
        await screen.findByText(
          /工程目录已重新定位；原有约束文档未被调用或修改/,
        ),
      ).toBeVisible();
      const newDirectoryCalls = () =>
        vi
          .mocked(createAiCliSession)
          .mock.calls.filter((call) => call[3] === "binding-1");
      if (autoConnectAi)
        await waitFor(() => expect(newDirectoryCalls()).toHaveLength(1));
      else expect(newDirectoryCalls()).toHaveLength(0);
    },
  );

  it("discards a directory selection when relocation is cancelled", async () => {
    renderPage();
    await screen.findAllByText("控制器工程");
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目" }));
    fireEvent.click(screen.getByRole("button", { name: "更换项目目录" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "测试选择目录" }),
    );
    const prompt = await screen.findByRole("dialog", {
      name: "允许本机 AI 连接新目录？",
    });
    fireEvent.click(within(prompt).getByRole("button", { name: "取消" }));
    expect(revokeLocalPath).toHaveBeenCalledWith("parent-1");
    expect(createProjectBinding).not.toHaveBeenCalled();
    expect(saveEngineeringProject).not.toHaveBeenCalled();
  });

it("does not prompt for a larger scan when a record contains truncated inventory", async () => {
    const truncated = {
      ...project,
      inventory: {
        scannedAt: "2026-12-01T00:00:00.000Z",
        fileCount: 5000,
        directoryCount: 20,
        sourceFileCount: 100,
        configFileCount: 5,
        artifactCount: 0,
        maxFiles: 5000,
        maxDepth: 12,
        truncated: true,
        scanMode: "standard" as const,
        unscannedDirectoryCount: 2,
        entries: [],
        warnings: ["已达到 5000 个文件上限"],
      },
    };
    vi.mocked(listEngineeringProjects).mockResolvedValue([truncated]);
    localStorage.setItem(
      "embedkit.project-local-bindings",
      JSON.stringify([
        {
          projectId: project.id,
          path: "D:\\firmware",
          bindingId: "binding-existing",
          verifiedAt: "2026-12-01T00:00:00.000Z",
        },
      ]),
    );
    vi.mocked(scanBoundProject).mockResolvedValue(
      accessScan("firmware", {
        ...truncated.inventory,
        maxFiles: 50000,
        maxDepth: 32,
        scanMode: "extended",
        truncated: false,
        warnings: [],
      }),
    );
    renderPage();
    await screen.findAllByText("控制器工程");
    expect(screen.queryByText(/扫描结果不完整/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "扩大范围重扫" }),
    ).not.toBeInTheDocument();
    expect(scanBoundProject).not.toHaveBeenCalled();
  });

  it("does not replace richer existing evidence with a lower-coverage timed-out rescan", async () => {
    const existingInventory = {
      scannedAt: "2026-12-01T00:00:00.000Z",
      fileCount: 5000,
      directoryCount: 120,
      sourceFileCount: 100,
      configFileCount: 5,
      artifactCount: 1,
      maxFiles: 5000,
      maxDepth: 12,
      truncated: true,
      scanMode: "standard" as const,
      unscannedDirectoryCount: 2,
      entries: [
        {
          path: "firmware.elf",
          kind: "file" as const,
          category: "artifact" as const,
          byteLength: 4096,
        },
      ],
      warnings: ["已达到 5000 个文件上限"],
    };
    const existingArtifacts = [
      {
        path: "firmware.elf",
        kind: "elf" as const,
        byteLength: 4096,
        modifiedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    vi.mocked(listEngineeringProjects).mockResolvedValue([
      {
        ...project,
        inventory: existingInventory,
        artifacts: existingArtifacts,
      },
    ]);
    localStorage.setItem(
      "embedkit.project-local-bindings",
      JSON.stringify([
        {
          projectId: project.id,
          path: "D:\\firmware",
          bindingId: "binding-existing",
          verifiedAt: "2026-12-01T00:00:00.000Z",
        },
      ]),
    );
    vi.mocked(scanBoundProject).mockResolvedValue(
      accessScan("firmware", {
        scanMode: "extended",
        fileCount: 900,
        directoryCount: 23,
        sourceFileCount: 20,
        configFileCount: 2,
        artifactCount: 0,
        maxFiles: 50000,
        maxDepth: 32,
        truncated: true,
        limitReasons: ["timeout"],
        unscannedDirectoryCount: 97,
        entries: Array(),
        warnings: ["扫描超过 30000 ms，已停止并保留当前结果"],
      }),
    );

    renderPage();
    await screen.findAllByText("控制器工程");
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目" }));
    fireEvent.click(screen.getByRole("button", { name: "更新目录清单" }));

    await waitFor(() =>
      expect(saveEngineeringProject).toHaveBeenCalledWith(
        expect.objectContaining({
          inventory: existingInventory,
          artifacts: existingArtifacts,
        }),
      ),
    );
    expect(
      await screen.findByText(/原有工程清单和产物证据未被覆盖/),
    ).toBeVisible();
  });

  it("keeps explicit scanning available without showing a truncated-scan prompt", async () => {
    const truncated = {
      ...project,
      inventory: {
        scannedAt: "2026-12-01T00:00:00.000Z",
        fileCount: 900,
        directoryCount: 23,
        sourceFileCount: 20,
        configFileCount: 2,
        artifactCount: 0,
        maxFiles: 50000,
        maxDepth: 32,
        truncated: true,
        scanMode: "extended" as const,
        limitReasons: ["timeout" as const],
        unscannedDirectoryCount: 311,
        entries: Array(),
        warnings: ["扫描超过 30000 ms，已停止并保留当前结果"],
      },
    };
    vi.mocked(listEngineeringProjects).mockResolvedValue([truncated]);
    localStorage.setItem(
      "embedkit.project-local-bindings",
      JSON.stringify([
        {
          projectId: project.id,
          path: "D:\\firmware",
          bindingId: "binding-existing",
          verifiedAt: "2026-12-01T00:00:00.000Z",
        },
      ]),
    );
    vi.mocked(scanBoundProject).mockResolvedValue(accessScan());

    renderPage();
    await screen.findAllByText("控制器工程");
    expect(screen.queryByText(/更具体的工程根目录/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目" }));
    fireEvent.click(screen.getByRole("button", { name: "更新目录清单" }));

    await waitFor(() =>
      expect(scanBoundProject).toHaveBeenCalledWith(
        "binding-existing",
        "standard",
      ),
    );
  });

  it("revokes the persistent binding when deleting a project record", async () => {
    localStorage.setItem(
      "embedkit.project-local-bindings",
      JSON.stringify([
        {
          projectId: project.id,
          path: "D:\\firmware",
          bindingId: "binding-existing",
          verifiedAt: "2026-12-01T00:00:00.000Z",
        },
      ]),
    );
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPage();
    await screen.findAllByText("控制器工程");
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目" }));
    fireEvent.click(screen.getByRole("button", { name: "删除当前项目记录" }));
    await waitFor(() =>
      expect(deleteEngineeringProject).toHaveBeenCalledWith(project.id),
    );
    expect(revokeProjectBinding).toHaveBeenCalledWith("binding-existing");
  });

  it("generates a portable constraint intent when creating a blank project", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([]);
    renderPage();
    await screen.findByText("从本地工程开始");
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目" }));
    fireEvent.click(screen.getByRole("button", { name: "新建空白档案" }));
    await waitFor(() =>
      expect(saveEngineeringProject).toHaveBeenCalledWith(
        expect.objectContaining({
          schemaVersion: 5,
          constraintIntent: expect.objectContaining({
            schemaVersion: 1,
            releasePolicy: "formal-only",
            intentDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
          }),
        }),
      ),
    );
    expect(
      JSON.stringify(vi.mocked(saveEngineeringProject).mock.calls[0][0]),
    ).not.toMatch(/[A-Z]:\\|selectionId|token/i);
  });

  it("creates one local project directory before saving the project archive", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([]);
    vi.mocked(createProjectDirectory).mockResolvedValue({
      schemaVersion: 1,
      operationId: "operation-1",
      selectionId: "target-1",
      name: "motor-controller",
      path: "D:\\projects\\motor-controller",
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    renderPage();
    await screen.findByText("从本地工程开始");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "新建本地工程" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "新建本地工程" }));
    await confirmConstraintInstall();
    fireEvent.change(screen.getByLabelText("工程目录名"), {
      target: { value: "motor-controller" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "测试选择目录" }),
    );
    expect(await screen.findByText("D:\\projects")).toBeVisible();
    expect(screen.getByText("D:\\projects\\motor-controller")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "创建本地工程" }));
    await waitFor(() =>
      expect(createProjectDirectory).toHaveBeenCalledWith(
        "parent-1",
        "motor-controller",
      ),
    );
    await waitFor(() =>
      expect(saveEngineeringProject).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "motor-controller",
          schemaVersion: 5,
          source: { kind: "local-directory", displayName: "motor-controller" },
          pathStatus: "available",
        }),
      ),
    );
    expect(
      JSON.stringify(vi.mocked(saveEngineeringProject).mock.calls[0][0]),
    ).not.toContain("D:\\projects");
    expect(revokeLocalPath).toHaveBeenCalledWith("parent-1");
    expect(revokeLocalPath).toHaveBeenCalledWith("target-1");
    expect(installProjectConstraints).toHaveBeenCalledWith("target-1", "embedded");
    expect(rollbackProjectDirectory).not.toHaveBeenCalled();
  });

  it("selects the project parent inside the page without opening a system picker", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([]);
    renderPage();
    await screen.findByText("从本地工程开始");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "新建本地工程" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "新建本地工程" }));
    await confirmConstraintInstall();
    fireEvent.change(screen.getByLabelText("工程目录名"), {
      target: { value: "demo" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "测试选择目录" }),
    );
    expect(await screen.findByText("D:\\projects\\demo")).toBeVisible();
  });

  it("rolls back the unchanged empty directory when project archive persistence fails", async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([]);
    vi.mocked(createProjectDirectory).mockResolvedValue({
      schemaVersion: 1,
      operationId: "operation-1",
      selectionId: "target-1",
      name: "demo",
      path: "D:\\projects\\demo",
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    vi.mocked(saveEngineeringProject).mockRejectedValueOnce(
      new Error("storage unavailable"),
    );
    renderPage();
    await screen.findByText("从本地工程开始");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "新建本地工程" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "新建本地工程" }));
    await confirmConstraintInstall();
    fireEvent.change(screen.getByLabelText("工程目录名"), {
      target: { value: "demo" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "测试选择目录" }),
    );
    await screen.findByText("D:\\projects");
    fireEvent.click(screen.getByRole("button", { name: "创建本地工程" }));
    await waitFor(() =>
      expect(rollbackProjectDirectory).toHaveBeenCalledWith("operation-1"),
    );
    expect(rollbackProjectConstraints).toHaveBeenCalledWith("constraint-op-1");
    expect(
      (await screen.findAllByText(/已回滚本次创建的空目录/)).length,
    ).toBeGreaterThan(0);
  });

  it("generates or preserves the constraint intent when importing a project archive", async () => {
    renderPage();
    await screen.findAllByText("控制器工程");
    fireEvent.click(screen.getByRole("button", { name: "工程中心菜单" }));
    fireEvent.click(screen.getByRole("button", { name: "项目" }));
    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    const archive = new File(
      [createEngineeringProjectArchive(createEngineeringProject("Imported"))],
      "project.json",
      { type: "application/json" },
    );
    fireEvent.change(input, { target: { files: [archive] } });
    await waitFor(() =>
      expect(saveEngineeringProject).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Imported（导入）",
          schemaVersion: 5,
          constraintIntent: expect.objectContaining({
            releasePolicy: "formal-only",
          }),
        }),
      ),
    );
  });
});
