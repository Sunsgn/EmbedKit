import { lstat, readFile } from 'node:fs/promises'
import { join, posix, win32 } from 'node:path'
import { TextDecoder } from 'node:util'
import { PROJECT_CONSTRAINT_BEGIN, PROJECT_CONSTRAINT_END, PROJECT_CONSTRAINT_LEGACY_ROUTE, PROJECT_CONSTRAINT_ROUTE } from './project-constraint-entry.js'
import { sha256 } from './project-constraint-package.js'

export const MERGED_CONSTRAINT_PATH = '.ai/MERGED_CONSTRAINTS.md'
export const MERGED_CONSTRAINT_SOURCE_PATHS = Object.freeze(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'AI-INSTRUCTIONS.md', '.github/copilot-instructions.md'])
export const MERGED_CONSTRAINT_SCHEMA = 'embedkit.merged-ai-constraints/v4'

const REFERENCE_LIMITS = Object.freeze({ maxFiles: 64, maxDepth: 8, maxFileBytes: 256 * 1024, maxTotalBytes: 1024 * 1024 })
const credentialDetectors = Object.freeze([
  { type: 'plaintext-bearer-credential', pattern: /\b(?:authorization\s*:\s*)?bearer\s+[a-z0-9._~+/=-]{12,}/i },
  { type: 'plaintext-api-credential', pattern: /\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|secret[_-]?key)\b\s*[:=]\s*["']?[a-z0-9._~+/=-]{12,}/i },
])
const opposingSecurityDirectives = Object.freeze([
  {
    topic: 'authentication-required',
    required: /(?:必须|需要|要求)(?:使用|提供|配置)?[^。；\n]{0,16}(?:认证|授权|令牌|凭据)|\brequires?\s+(?:authentication|authorization|credentials?)\b/i,
    relaxed: /(?:无需任何?|允许匿名)[^。；\n]{0,8}(?:认证|授权|令牌|凭据|访问)?|\b(?:without authentication|anonymous access is allowed)\b/i,
  },
  {
    topic: 'plaintext-credential-storage',
    required: /(?:禁止|不得)[^。；\n]{0,12}(?:明文|源码|日志)[^。；\n]{0,12}(?:密钥|令牌|凭据)|\b(?:must not|never)\b[^.\n]{0,20}\b(?:plaintext|source|logs?)\b[^.\n]{0,20}\bcredentials?\b/i,
    relaxed: /(?:允许|可以)[^。；\n]{0,12}(?:明文|源码|日志)[^。；\n]{0,12}(?:密钥|令牌|凭据)|\b(?:may|can)\b[^.\n]{0,20}\b(?:store|log)\b[^.\n]{0,20}\bcredentials?\b/i,
  },
])

const generalRules = `### EmbedKit 通用约束（EMBEDKIT-GENERAL）

- 产品能力保持平台无关；芯片、RTOS、IDE、工具链和操作系统差异进入适配器，不写死在通用模型中。
- 导入工程只建立安全目录关联并生成合并约束，不因发现 BOM、EDA、固件或源码文件自动启动专业分析；只有用户当前任务命中相应专业时，AI 才按项目规则读取和处理相关文件。
- 收到实现类任务后先读取现有工程证据并按规则索引加载当前任务所需Profile、专业规范和一个主工作流；先给出运行或设计模型、资源影响、阻塞性未知项、方案和验证方法，再开始实现，不因芯片或平台名称默认裸机、RTOS、工具链或硬件资源。
- 优先用文件名、目录和符号检索定位目标，再按需读取相关片段；不要默认全文读取源码、长日志、生成文件或整套规范。限制检索及命令输出，复用未变化的已读内容与已有验证证据；精确检索不足以判断风险时说明原因并扩大范围，不得省略必要证据或门禁。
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
5. 本文件是生成产物，不得直接编辑；永久项目规则应修改对应来源文件后重新生成。
6. \`SECURITY-FINDINGS\` 中的 \`BLOCKING\` 项和 \`CONFLICTS\` 中的 \`CONFLICT\` 项未关闭前，不得执行依赖相关规则的写入、外部访问或危险操作；\`REVIEW\` 只表示需要复核，不得冒充已确认冲突。`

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

function scanCredentials(text, path) {
  const findings = []
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    for (const detector of credentialDetectors) {
      if (detector.pattern.test(line)) findings.push({ code: detector.type, severity: 'blocking', path, line: index + 1 })
    }
  }
  return findings
}

function markdownReferences(text) {
  const paths = new Set()
  const pattern = /\[[^\]]*\]\(([^)\s]+\.md(?:#[^)\s]*)?)\)|`([^`\r\n]+\.md(?:#[^`\r\n]*)?)`/giu
  for (const match of text.matchAll(pattern)) {
    const path = (match[1] || match[2]).replace(/[?#].*$/u, '')
    if (!/[?*\[\]]/u.test(path)) paths.add(path)
  }
  return [...paths]
}

function resolveProjectReference(fromPath, reference) {
  const value = reference.replaceAll('\\', '/')
  if (!value || value.startsWith('/') || win32.isAbsolute(reference) || /^[a-z][a-z0-9+.-]*:/iu.test(value)) return null
  const projectRooted = /^(?:\.ai(?:-engineering)?|\.github)\//u.test(value)
  const resolved = posix.normalize(projectRooted ? value : posix.join(posix.dirname(fromPath), value))
  return resolved === '..' || resolved.startsWith('../') ? null : resolved.replace(/^\.\//u, '')
}

async function readReferencedMarkdown(root, relativePath, maxFileBytes) {
  const segments = relativePath.split('/').filter(Boolean)
  if (!segments.length) return { error: 'invalid-reference' }
  let current = root
  for (let index = 0; index < segments.length; index += 1) {
    current = join(current, segments[index])
    const info = await pathInfo(current)
    if (!info) return { error: 'missing-reference' }
    if (info.isSymbolicLink()) return { error: 'indirect-reference' }
    if (index < segments.length - 1 && !info.isDirectory()) return { error: 'invalid-reference' }
    if (index === segments.length - 1) {
      if (!info.isFile()) return { error: 'invalid-reference' }
      if (info.size > maxFileBytes) return { error: 'reference-file-size-limit' }
    }
  }
  const content = await readFile(current)
  try { return { content, text: new TextDecoder('utf-8', { fatal: true }).decode(content) } }
  catch { return { error: 'reference-invalid-utf8' } }
}

function findDirectiveConflicts(documents) {
  const conflicts = []
  for (const directive of opposingSecurityDirectives) {
    const required = documents.filter(item => directive.required.test(item.text)).map(item => item.path)
    const relaxed = documents.filter(item => directive.relaxed.test(item.text)).map(item => item.path)
    if (required.length && relaxed.length) conflicts.push({ code: 'security-directive-conflict', severity: 'blocking', topic: directive.topic, paths: [...new Set([...required, ...relaxed])].sort() })
  }
  return conflicts
}

async function auditReferencedRules(root, roots, options) {
  const limits = { ...REFERENCE_LIMITS, ...options }
  const documents = roots.map(item => ({ path: item.path, text: item.text }))
  const references = new Array(), findings = roots.flatMap(item => scanCredentials(item.text, item.path))
  const visited = new Set(roots.map(item => item.path))
  const queue = roots.flatMap(item => markdownReferences(item.text).map(reference => ({ from: item.path, reference, depth: 1 })))
  let totalBytes = 0
  while (queue.length) {
    const current = queue.shift()
    const path = resolveProjectReference(current.from, current.reference)
    if (!path) { findings.push({ code: 'reference-outside-project', severity: 'blocking', path: current.from }); continue }
    if (path === MERGED_CONSTRAINT_PATH) continue
    if (visited.has(path)) continue
    visited.add(path)
    if (current.depth > limits.maxDepth) { findings.push({ code: 'reference-depth-limit', severity: 'review', path }); continue }
    if (references.length >= limits.maxFiles) { findings.push({ code: 'reference-count-limit', severity: 'review', path }); break }
    const loaded = await readReferencedMarkdown(root, path, limits.maxFileBytes)
    if (loaded.error) {
      findings.push({ code: loaded.error, severity: loaded.error === 'missing-reference' ? 'review' : 'blocking', path })
      continue
    }
    totalBytes += loaded.content.length
    if (totalBytes > limits.maxTotalBytes) { findings.push({ code: 'reference-total-size-limit', severity: 'review', path }); break }
    const record = { path, sha256: sha256(loaded.content), referencedBy: current.from }
    references.push(record); documents.push({ path, text: loaded.text })
    findings.push(...scanCredentials(loaded.text, path))
    for (const reference of markdownReferences(loaded.text)) queue.push({ from: path, reference, depth: current.depth + 1 })
  }
  const platformGroups = new Map()
  for (const item of references.filter(item => /(?:^|\/)[^/]+\.platform\.md$/iu.test(item.path))) {
    const directory = posix.dirname(item.path), group = platformGroups.get(directory) || []
    group.push(item); platformGroups.set(directory, group)
  }
  for (const group of platformGroups.values()) {
    if (group.length > 1 && new Set(group.map(item => item.sha256)).size > 1) findings.push({ code: 'platform-adapter-drift', severity: 'review', paths: group.map(item => item.path).sort() })
  }
  findings.push(...findDirectiveConflicts(documents))
  return { references: references.sort((a, b) => a.path.localeCompare(b.path)), findings }
}

export async function collectMergedConstraintSources(root, { maxFileBytes = 256 * 1024, maxTotalBytes = 1024 * 1024, managedSourceFiles = new Map(), ...referenceOptions } = {}) {
  if (!(managedSourceFiles instanceof Map)) throw new Error('Managed AI constraint sources must be provided as a Map')
  const sources = new Array(), rootDocuments = new Array()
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
    rootDocuments.push({ path: relativePath, text: projectText })
    const managedSource = managedSourceFiles.get(relativePath)
    const classification = equivalentManagedText(content, managedSource) || (hadManagedBlock && !projectText)
      ? 'embedkit-adapter'
      : 'project-owned'
    sources.push({ path: relativePath, sha256: sha256(content), classification, content: classification === 'project-owned' ? projectText : '' })
  }
  const audit = await auditReferencedRules(root, rootDocuments, referenceOptions)
  for (const source of sources) {
    const sensitive = audit.findings.some(item => item.severity === 'blocking' && item.path === source.path && item.code.includes('credential'))
    if (sensitive) { source.classification = 'project-owned-sensitive'; source.content = '' }
  }
  Object.defineProperty(sources, 'audit', { value: audit, enumerable: false })
  return sources
}

export function buildMergedConstraintDocument(sources) {
  const audit = sources.audit || { references: new Array(), findings: new Array() }
  const normalizedSources = sources.map(source => ({ ...source, classification: source.classification || 'project-owned' }))
  const sourceDigest = sha256(JSON.stringify({ sources: normalizedSources.map(source => ({ path: source.path, sha256: source.sha256, classification: source.classification })), references: audit.references, findings: audit.findings }))
  const projectSources = normalizedSources.filter(source => source.classification === 'project-owned' && source.content)
  const adapterSources = normalizedSources.filter(source => source.classification === 'embedkit-adapter')
  const sensitiveSources = normalizedSources.filter(source => source.classification === 'project-owned-sensitive')
  const projectRules = projectSources.length
    ? projectSources.map(source => `### 项目专属约束来源：${source.path}\n\n<!-- EMBEDKIT-PROJECT-SOURCE:BEGIN path=${source.path} sha256=${source.sha256} -->\n${source.content}\n<!-- EMBEDKIT-PROJECT-SOURCE:END -->`).join('\n\n')
    : sensitiveSources.length
      ? `### 已隔离的项目规则来源\n\n${sensitiveSources.map(source => `- \`${source.path}\` · 检测到高置信敏感信息，正文未复制；请先轮换凭据并清理源文件。`).join('\n')}`
      : '### 项目专属约束（PROJECT-OWNED）\n\n未发现受支持的既有 AI 规则入口。项目事实仍必须来自当前工程证据，未知项不得用经验补齐。'
  const adapterRules = adapterSources.length
    ? adapterSources.map(source => `- \`${source.path}\` · SHA-256 \`${source.sha256}\``).join('\n')
    : '- 未发现与当前 EmbedKit 包一致的文件型工具适配入口。此结果仅表示项目入口文件未匹配当前包，不代表 EmbedKit AI CLI 的运行时提示注入不可用。'
  const referenceRules = audit.references.length
    ? audit.references.map(item => `- \`${item.path}\` · SHA-256 \`${item.sha256}\` · 引用自 \`${item.referencedBy}\``).join('\n')
    : '- 未发现受支持入口引用的项目内 Markdown 规则。'
  const securityFindings = audit.findings.filter(item => item.code.includes('credential'))
  const securityRules = securityFindings.length
    ? securityFindings.map(item => `- **BLOCKING** · \`${item.code}\` · \`${item.path}:${item.line}\` · 值已脱敏且未复制。`).join('\n')
    : '- 未检测到高置信明文凭据模式。该结果不替代人工安全审查。'
  const conflictFindings = audit.findings.filter(item => !item.code.includes('credential'))
  const conflictRules = conflictFindings.length
    ? conflictFindings.map(item => `- **${item.severity === 'blocking' ? 'CONFLICT' : 'REVIEW'}** · \`${item.code}\` · ${(item.paths || [item.path]).filter(Boolean).map(path => `\`${path}\``).join('、')}${item.topic ? ` · 主题 \`${item.topic}\`` : ''}`).join('\n')
    : '- 未发现确定性冲突或平台适配漂移。'
  return `<!-- EMBEDKIT-MERGED-AI-CONSTRAINTS schema=${MERGED_CONSTRAINT_SCHEMA} sourceDigest=${sourceDigest} -->
# AI 合并约束

本文件由 EmbedKit 从项目现有 AI 规则入口确定性生成。AI 开始或继续任务前必须完整读取本文件，并按来源标签合并执行。工具适配入口只负责发现和路由，不作为项目专属技术约束重复执行。

## 项目专属约束（PROJECT-OWNED）

${projectRules}

## 文件型工具适配入口（EMBEDKIT-FILE-ADAPTERS）

本节只检查项目中的入口文件是否与当前 EmbedKit 包等价，不判定 Local Agent 或其他客户端的运行时加载能力。运行时提示注入与文件匹配是相互独立的加载通道。以下匹配文件保留为客户端发现入口；它们不是项目专属规则，正文不在本文件中重复。下列 SHA-256 仍对应项目文件原始字节：

${adapterRules}

## 引用规则审计（REFERENCED-RULES）

以下文件由受支持入口递归引用，仅做只读审计，不自动把正文并入项目规则：

${referenceRules}

## 安全发现（SECURITY-FINDINGS）

${securityRules}

## 冲突与漂移（CONFLICTS）

${conflictRules}

## EmbedKit 通用约束

${generalRules}

## 合并执行

${mergeRules}
`
}

export const mergedConstraintPromptPrefix = `在处理本次请求前，必须先完整读取项目根目录下的 ${MERGED_CONSTRAINT_PATH}，按其中的 PROJECT、EMBEDKIT-GENERAL、MERGED 与 CONFLICT 规则执行。若合并规则指向项目内的 .ai-engineering，则继续读取 rules/00_规范效力与加载规则.md 和 RULES_INDEX.md，并按当前任务只加载命中的Profile、专业规范和一个主工作流；实现前先给出运行或设计模型、项目证据、资源影响、阻塞性未知项、方案和验证方法。不得仅凭本提示推测文件内容；若必需规则不可读取，必须停止依赖该规则的修改并明确报告。`
