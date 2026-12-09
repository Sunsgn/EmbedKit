import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { TextDecoder } from 'node:util'
import { PROJECT_CONSTRAINT_BEGIN, PROJECT_CONSTRAINT_END, PROJECT_CONSTRAINT_LEGACY_ROUTE, PROJECT_CONSTRAINT_ROUTE } from './project-constraint-entry.js'
import { sha256 } from './project-constraint-package.js'

export const MERGED_CONSTRAINT_PATH = '.ai/MERGED_CONSTRAINTS.md'
export const MERGED_CONSTRAINT_SOURCE_PATHS = Object.freeze(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'AI-INSTRUCTIONS.md', '.github/copilot-instructions.md'])
export const MERGED_CONSTRAINT_SCHEMA = 'embedkit.merged-ai-constraints/v2'

const generalRules = `### EmbedKit 通用约束（EMBEDKIT-GENERAL）

- 产品能力保持平台无关；芯片、RTOS、IDE、工具链和操作系统差异进入适配器，不写死在通用模型中。
- 导入工程只建立安全目录关联并生成合并约束，不因发现 BOM、EDA、固件或源码文件自动启动专业分析；只有用户当前任务命中相应专业时，AI 才按项目规则读取和处理相关文件。
- 收到实现类任务后先读取现有工程证据并按规则索引加载当前任务所需Profile、专业规范和一个主工作流；先给出运行或设计模型、资源影响、阻塞性未知项、方案和验证方法，再开始实现，不因芯片或平台名称默认裸机、RTOS、工具链或硬件资源。
- 结论必须保留文件、行号、输入、版本、计算依据、可信度和未知项；静态推测、自动化测试与真实设备验证必须明确区分。
- 本地源码、固件、MAP、日志和设备数据默认仅在本地处理；外部上传、危险硬件操作、Git 推送、发布和生产切换必须另行明确授权。
- 输入、日志、队列、文件和长任务必须有上限、超时、取消、失败分类、资源释放和恢复路径；未知格式安全降级并保留原始证据。
- 持久化数据、导入导出和接口必须版本化并兼容旧数据；修改后执行定向测试和受影响回归，通过后只提交本次相关文件。
- 只有入口、静态页面、Mock、单一成功路径或不能产生可带走结果的实现不得认定为完成。`

const mergeRules = `### 合并与冲突规则（MERGE）

1. 同时满足下方全部项目来源规则与 EmbedKit 通用约束，取约束交集；更具体的项目规则在其作用域内优先，但不得放宽安全、事实和证据底线。
2. 每项关键决定标明来源：\`PROJECT:<相对路径>\`、\`EMBEDKIT-GENERAL\`、\`MERGED\` 或 \`CONFLICT\`。
3. 来源之间或项目规则与通用约束无法同时满足时，停止依赖该结论的写入或危险操作，列出双方内容、影响和建议，由用户裁决。
4. 用户临时裁决只绑定当前任务；除非用户明确要求，不得自动改写项目源规则。
5. 本文件是生成产物，不得直接编辑；永久项目规则应修改对应来源文件后重新生成。`

async function pathInfo(path) { try { return await lstat(path) } catch (error) { if (error?.code === 'ENOENT') return null; throw error } }

function equivalentManagedText(content, managedSource) {
  if (!managedSource) return false
  try {
    const normalize = value => new TextDecoder('utf-8', { fatal: true }).decode(value).replace(/^\uFEFF/u, '').replaceAll('\r\n', '\n')
    return normalize(content) === normalize(managedSource)
  } catch { return false }
}

function removeKnownEmbedKitBlock(text, relativePath) {
  const begin = text.indexOf(PROJECT_CONSTRAINT_BEGIN), end = text.indexOf(PROJECT_CONSTRAINT_END)
  if (begin < 0 && end < 0) return text
  if (begin < 0 || end < begin || text.indexOf(PROJECT_CONSTRAINT_BEGIN, begin + 1) >= 0 || text.indexOf(PROJECT_CONSTRAINT_END, end + 1) >= 0) throw new Error(`Existing EmbedKit managed block is invalid: ${relativePath}`)
  const block = text.slice(begin, end + PROJECT_CONSTRAINT_END.length).replaceAll('\r\n', '\n')
  if (block !== PROJECT_CONSTRAINT_ROUTE && block !== PROJECT_CONSTRAINT_LEGACY_ROUTE) throw new Error(`Existing EmbedKit managed block differs from the supported version: ${relativePath}`)
  return `${text.slice(0, begin)}${text.slice(end + PROJECT_CONSTRAINT_END.length)}`.replace(/\s+$/, '')
}

export async function collectMergedConstraintSources(root, { maxFileBytes = 256 * 1024, maxTotalBytes = 1024 * 1024, managedSourceFiles = new Map() } = {}) {
  if (!(managedSourceFiles instanceof Map)) throw new Error('Managed AI constraint sources must be provided as a Map')
  const sources = new Array()
  let totalBytes = 0
  for (const relativePath of MERGED_CONSTRAINT_SOURCE_PATHS) {
    const segments = relativePath.split('/'), target = join(root, ...segments)
    let current = root, missing = false
    for (let index = 0; index < segments.length; index += 1) {
      current = join(current, segments[index])
      const info = await pathInfo(current)
      if (!info) { missing = true; break }
      if (info.isSymbolicLink() || (index < segments.length - 1 && !info.isDirectory())) throw new Error(`AI constraint source is not a direct path: ${relativePath}`)
      if (index === segments.length - 1 && !info.isFile()) throw new Error(`AI constraint source is not a direct file: ${relativePath}`)
      if (index === segments.length - 1 && info.size > maxFileBytes) throw new Error(`AI constraint source exceeds ${maxFileBytes} bytes: ${relativePath}`)
    }
    if (missing) continue
    const content = await readFile(target)
    totalBytes += content.length
    if (totalBytes > maxTotalBytes) throw new Error(`AI constraint sources exceed ${maxTotalBytes} bytes`)
    let text
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(content) }
    catch { throw new Error(`AI constraint source is not valid UTF-8: ${relativePath}`) }
    const hadManagedBlock = text.includes(PROJECT_CONSTRAINT_BEGIN) || text.includes(PROJECT_CONSTRAINT_END)
    const projectText = removeKnownEmbedKitBlock(text, relativePath).trim()
    const managedSource = managedSourceFiles.get(relativePath)
    const classification = equivalentManagedText(content, managedSource) || (hadManagedBlock && !projectText)
      ? 'embedkit-adapter'
      : 'project-owned'
    sources.push({ path: relativePath, sha256: sha256(content), classification, content: classification === 'project-owned' ? projectText : '' })
  }
  return sources
}

export function buildMergedConstraintDocument(sources) {
  const normalizedSources = sources.map(source => ({ ...source, classification: source.classification || 'project-owned' }))
  const sourceDigest = sha256(JSON.stringify(normalizedSources.map(source => ({ path: source.path, sha256: source.sha256, classification: source.classification }))))
  const projectSources = normalizedSources.filter(source => source.classification === 'project-owned' && source.content)
  const adapterSources = normalizedSources.filter(source => source.classification === 'embedkit-adapter')
  const projectRules = projectSources.length
    ? projectSources.map(source => `### 项目专属约束来源：${source.path}\n\n<!-- EMBEDKIT-PROJECT-SOURCE:BEGIN path=${source.path} sha256=${source.sha256} -->\n${source.content}\n<!-- EMBEDKIT-PROJECT-SOURCE:END -->`).join('\n\n')
    : '### 项目专属约束（PROJECT-OWNED）\n\n未发现受支持的既有 AI 规则入口。项目事实仍必须来自当前工程证据，未知项不得用经验补齐。'
  const adapterRules = adapterSources.length
    ? adapterSources.map(source => `- \`${source.path}\` · SHA-256 \`${source.sha256}\``).join('\n')
    : '- 未发现与当前 EmbedKit 包一致的工具适配入口。'
  return `<!-- EMBEDKIT-MERGED-AI-CONSTRAINTS schema=${MERGED_CONSTRAINT_SCHEMA} sourceDigest=${sourceDigest} -->
# AI 合并约束

本文件由 EmbedKit 从项目现有 AI 规则入口确定性生成。AI 开始或继续任务前必须完整读取本文件，并按来源标签合并执行。工具适配入口只负责发现和路由，不作为项目专属技术约束重复执行。

## 项目专属约束（PROJECT-OWNED）

${projectRules}

## 工具适配入口（EMBEDKIT-ADAPTERS）

以下文件与当前 EmbedKit 包在严格 UTF-8 文本、BOM 和换行规范化后等价，保留为客户端发现入口；它们不是项目专属规则，正文不在本文件中重复。下列 SHA-256 仍对应项目文件原始字节：

${adapterRules}

## EmbedKit 通用约束

${generalRules}

## 合并执行

${mergeRules}
`
}

export const mergedConstraintPromptPrefix = `在处理本次请求前，必须先完整读取项目根目录下的 ${MERGED_CONSTRAINT_PATH}，按其中的 PROJECT、EMBEDKIT-GENERAL、MERGED 与 CONFLICT 规则执行。若合并规则指向项目内的 .ai-engineering，则继续读取 rules/00_规范效力与加载规则.md 和 RULES_INDEX.md，并按当前任务只加载命中的Profile、专业规范和一个主工作流；实现前先给出运行或设计模型、项目证据、资源影响、阻塞性未知项、方案和验证方法。不得仅凭本提示推测文件内容；若必需规则不可读取，必须停止依赖该规则的修改并明确报告。`
