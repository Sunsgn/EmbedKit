import {
  Bot,
  Boxes,
  ChevronDown,
  Clock3,
  Cpu,
  Download,
  FilePenLine,
  FileUp,
  FolderOpen,
  FolderSearch,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState, type ChangeEvent } from "react";
import type { EngineeringProject } from "../../types/product";
import type { AiCliTool } from "../../services/aiCli";

export type EngineeringWorkspaceView =
  | "overview"
  | "structure"
  | "assistant"
  | "automation"
  | "management"
  | "details";

interface Props {
  projects: EngineeringProject[];
  projectPaths: Record<string, string>;
  openProjectIds: string[];
  activeProjectId: string;
  activeView: EngineeringWorkspaceView;
  overlayOpen?: boolean;
  aiTools: AiCliTool[];
  aiToolId: string;
  aiModel: string;
  actualAiModel?: string;
  message: string;
  busy: boolean;
  canCreate: boolean;
  canImport: boolean;
  onOpenProject: (project: EngineeringProject) => void;
  onCloseProject: (projectId: string) => void;
  onSelectView: (view: EngineeringWorkspaceView) => void;
  onSelectAiTool: (toolId: string) => void;
  onOpenAiSettings: () => void;
  onNewLocalProject: () => void;
  onImportDirectory: () => void;
  onCreateBlank: () => void;
  onImportArchive: (file: File) => void;
  onRescan: () => void;
  onRelocate: () => void;
  onOpenPath: () => void;
  onExport: () => void;
  onDelete: () => void;
}

const views: Array<{
  id: EngineeringWorkspaceView;
  label: string;
  icon: typeof Bot;
}> = [
  { id: "assistant", label: "AI 对话", icon: Bot },
  { id: "automation", label: "自动巡检", icon: Clock3 },
  { id: "management", label: "项目配置", icon: FolderOpen },
  { id: "overview", label: "项目概览", icon: Cpu },
  { id: "structure", label: "架构与产物", icon: Boxes },
  { id: "details", label: "说明与备注", icon: FilePenLine },
];

export default function EngineeringWorkspaceChrome(props: Props) {
  const [open, setOpen] = useState(false),
    [search, setSearch] = useState(""),
    [menuSection, setMenuSection] = useState<"root" | "projects">("root");
  const configuredModel = props.aiTools.find(
    (tool) => tool.id === props.aiToolId,
  )?.configuredModel;
  const active =
    props.projects.find((item) => item.id === props.activeProjectId) ?? null;
  const opened = props.openProjectIds
    .map((id) => props.projects.find((item) => item.id === id))
    .filter((item): item is EngineeringProject => Boolean(item));
  const filtered = useMemo(
    () =>
      props.projects.filter((item) =>
        `${item.name} ${props.projectPaths[item.id] ?? ""} ${item.group ?? ""} ${item.tags.join(" ")}`
          .toLocaleLowerCase()
          .includes(search.trim().toLocaleLowerCase()),
      ),
    [props.projects, props.projectPaths, search],
  );
  const choose = (action: () => void) => {
    action();
    setOpen(false);
  };
  const toggleMenu = () => {
    setOpen((value) => !value);
    setMenuSection("root");
  };
  const importArchive = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) props.onImportArchive(file);
    event.currentTarget.value = "";
    setOpen(false);
  };

  return (
    <>
      <header className={`relative shrink-0 rounded-xl border border-[#30363d] bg-[#0d1117] shadow-lg shadow-black/10 ${props.overlayOpen ? "z-[60]" : ""}`}>
        <div className="flex min-h-14 flex-wrap items-center gap-3 px-4 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <span className="rounded-lg bg-blue-500/10 p-2 text-blue-300">
              <Cpu size={17} />
            </span>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold">
                嵌入式工程工作台
              </h1>
              <p className="truncate text-[9px] text-gray-600">
                {active?.name ?? "尚未打开项目"}
                {props.message ? ` · ${props.message}` : ""}
              </p>
            </div>
          </div>
          <div role="status" aria-label="工程中心当前 AI 配置" className="flex items-center gap-1 rounded-lg border border-[#30363d] bg-[#111820] px-2 py-1 text-[10px] text-gray-500">
            <Bot size={13} className="text-purple-300" />
            <span>使用</span>
            <select
              aria-label="工程中心 AI CLI"
              value={props.aiToolId}
              onChange={(event) => props.onSelectAiTool(event.target.value)}
              className="max-w-36 rounded border border-[#30363d] bg-[#0d1117] px-1.5 py-1 text-xs text-gray-200 outline-none focus:border-purple-500"
            >
              <option value="">未配置 AI CLI</option>
              {props.aiTools.map((tool) => (
                <option key={tool.id} value={tool.id} disabled={!tool.available}>
                  {tool.name}
                </option>
              ))}
            </select>
            <b className="max-w-40 truncate text-xs text-gray-200" title={props.actualAiModel || props.aiModel || configuredModel || "CLI 默认模型"}>
              {props.actualAiModel || props.aiModel || configuredModel || "CLI 默认模型"}
            </b>
            <button
              type="button"
              onClick={props.onOpenAiSettings}
              aria-label="去 AI 助手设置"
              title="在 AI 助手中管理工具、模型、权限和超时"
              className="rounded px-1.5 py-1 text-purple-300 hover:bg-purple-500/10"
            >
              设置
            </button>
          </div>
          <div className="relative">
            <button
              aria-label="工程中心菜单"
              aria-expanded={open}
              onClick={toggleMenu}
              className="flex min-w-44 items-center justify-between gap-3 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-xs text-black"
            >
              <span className="min-w-0 truncate">
                {active?.name ?? "工程中心"}
              </span>
              <ChevronDown size={13} />
            </button>
            {open && (
              <section
                role="dialog"
                aria-label="工程中心"
                className="absolute right-0 top-[calc(100%+8px)] z-40 w-[min(440px,calc(100vw-32px))] overflow-hidden rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl shadow-black/50"
              >
                {active && (
                  <div className="border-b border-[#30363d] p-3">
                    <p className="mb-2 text-[9px] font-semibold uppercase tracking-wider text-gray-600">
                      当前项目视图
                    </p>
                    <div className="grid grid-cols-2 gap-1">
                      {views.map((item) => {
                        const Icon = item.icon;
                        return (
                          <button
                            key={item.id}
                            onClick={() =>
                              choose(() => props.onSelectView(item.id))
                            }
                            className={`flex items-center gap-2 rounded-lg px-3 py-2 text-left text-xs ${props.activeView === item.id ? "bg-blue-500/15 text-blue-200" : "text-gray-400 hover:bg-white/5"}`}
                          >
                            <Icon size={13} />
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="border-b border-[#30363d] p-2">
                  <button
                    type="button"
                    aria-label="项目"
                    onClick={() => choose(() => props.onSelectView("management"))}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs text-gray-400 hover:bg-white/5"
                  >
                    <span>项目配置</span>
                    <FolderOpen size={13} />
                  </button>
                </div>
                {menuSection === "projects" && <div className="border-b border-[#30363d] p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <p className="text-[9px] font-semibold uppercase tracking-wider text-gray-600">
                      项目
                    </p>
                    <span className="text-[9px] text-gray-600">
                      已打开 {opened.length}/8
                    </span>
                  </div>
                  <label className="flex items-center gap-2 rounded-lg border border-[#30363d] bg-[#0d1117] px-3">
                    <Search size={12} className="text-gray-600" />
                    <input
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder="搜索项目、分组或标签"
                      className="min-w-0 flex-1 bg-transparent py-2 text-xs outline-none"
                    />
                  </label>
                  <div className="mt-2 max-h-48 space-y-1 overflow-y-auto scrollbar-thin">
                    {filtered.map((item) => (
                      <button
                        key={item.id}
                        aria-label={`${item.name}${props.openProjectIds.includes(item.id) ? "已打开" : item.source?.kind === "local-directory" ? "本地" : "档案"}`}
                        onClick={() => choose(() => props.onOpenProject(item))}
                        className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs ${item.id === active?.id ? "bg-blue-500/10 text-blue-200" : "text-gray-400 hover:bg-white/5"}`}
                      >
                        <span className="min-w-0 flex-1" title={props.projectPaths[item.id] || item.name}>
                          <span className="block truncate">{item.name}</span>
                          <small className="block break-all text-[9px] text-gray-600">{props.projectPaths[item.id] || "未绑定本机目录"}</small>
                        </span>
                        <small className="text-[9px] text-gray-700">
                          {props.openProjectIds.includes(item.id)
                            ? "已打开"
                            : item.source?.kind === "local-directory"
                              ? "本地"
                              : "档案"}
                        </small>
                      </button>
                    ))}
                    {!filtered.length && (
                      <p className="py-5 text-center text-xs text-gray-600">
                        没有匹配项目
                      </p>
                    )}
                  </div>
                </div>}
                {menuSection === "projects" && <div className="border-b border-[#30363d] p-3">
                  <p className="mb-2 text-[9px] font-semibold uppercase tracking-wider text-gray-600">
                    项目操作
                  </p>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      onClick={() => choose(props.onNewLocalProject)}
                      disabled={!props.canCreate || props.busy}
                      className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-blue-300 hover:bg-blue-500/10 disabled:opacity-40"
                    >
                      <FolderOpen size={13} />
                      新建本地项目
                    </button>
                    <button
                      onClick={() => choose(props.onImportDirectory)}
                      disabled={!props.canImport || props.busy}
                      className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-green-300 hover:bg-green-500/10 disabled:opacity-40"
                    >
                      <FolderSearch size={13} />
                      导入已有项目
                    </button>
                    <button
                      onClick={() => choose(props.onCreateBlank)}
                      className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-gray-400 hover:bg-white/5"
                    >
                      <Plus size={13} />
                      新建空白档案
                    </button>
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-xs text-gray-400 hover:bg-white/5">
                      <FileUp size={13} />
                      导入 JSON 档案
                      <input
                        type="file"
                        accept="application/json,.json"
                        className="hidden"
                        onChange={importArchive}
                      />
                    </label>
                  </div>
                </div>}
                {menuSection === "projects" && active && (
                  <div className="border-b border-[#30363d] p-3">
                    <p className="mb-2 text-[9px] font-semibold uppercase tracking-wider text-gray-600">
                      当前项目操作
                    </p>
                  <div className="grid grid-cols-2 gap-1 p-3">
                    <button
                      onClick={() => choose(props.onRescan)}
                      disabled={!props.canImport || props.busy}
                      className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-gray-400 hover:bg-white/5 disabled:opacity-40"
                    >
                      <RefreshCw size={13} />
                      更新目录清单
                    </button>
                    <button
                      onClick={() => choose(props.onRelocate)}
                      disabled={!props.canImport || props.busy}
                      className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-gray-400 hover:bg-white/5 disabled:opacity-40"
                    >
                      <FolderSearch size={13} />
                      更换项目目录
                    </button>
                    <button
                      aria-label="打开项目路径"
                      onClick={() => choose(props.onOpenPath)}
                      disabled={!props.canImport || props.busy}
                      className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-gray-400 hover:bg-white/5 disabled:opacity-40"
                    >
                      <FolderOpen size={13} />
                      打开项目路径
                    </button>
                    <button
                      onClick={() => choose(props.onExport)}
                      className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-gray-400 hover:bg-white/5"
                    >
                      <Download size={13} />
                      导出项目档案
                    </button>
                    <button
                      onClick={() => choose(props.onDelete)}
                      className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-red-300 hover:bg-red-500/10"
                    >
                      <Trash2 size={13} />
                      删除当前项目记录
                    </button>
                  </div>
                  </div>
                )}
              </section>
            )}
          </div>
        </div>
        {!!opened.length && (
          <nav
            aria-label="已打开项目"
            className="flex min-h-9 items-end gap-1 overflow-x-auto border-t border-[#30363d] px-2 pt-1 scrollbar-thin"
          >
            {opened.map((item) => (
              <div
                key={item.id}
                className={`group flex max-w-64 shrink-0 items-center rounded-t-lg border border-b-0 px-1 ${item.id === active?.id ? "border-[#30363d] bg-[#161b22] text-blue-200" : "border-transparent text-gray-500 hover:bg-white/[0.03]"}`}
              >
                <button
                  onClick={() => props.onOpenProject(item)}
                  className="min-w-0 flex-1 truncate px-2 py-2 text-left text-[11px]"
                >
                  {item.name}
                </button>
                <button
                  aria-label={`关闭项目 ${item.name}`}
                  onClick={() => props.onCloseProject(item.id)}
                  className="rounded p-1 opacity-60 hover:bg-white/10 group-hover:opacity-100"
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </nav>
        )}
      </header>
    </>
  );
}
