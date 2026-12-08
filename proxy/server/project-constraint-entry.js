import { TextDecoder } from 'node:util'
import { sha256 } from './project-constraint-package.js'

export const PROJECT_CONSTRAINT_ENTRY_FILES = new Set(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'AI-INSTRUCTIONS.md', '.github/copilot-instructions.md'])
export const PROJECT_CONSTRAINT_BEGIN = '<!-- EMBEDKIT-AI-CONSTRAINTS:BEGIN schema=1 -->'
export const PROJECT_CONSTRAINT_END = '<!-- EMBEDKIT-AI-CONSTRAINTS:END -->'
export const PROJECT_CONSTRAINT_ROUTE = `${PROJECT_CONSTRAINT_BEGIN}\n## EmbedKit AI 嵌入式工程约束\n\n开始或继续开发前，读取 \`.ai-engineering/rules/00_规范效力与加载规则.md\`，再按 \`.ai-engineering/RULES_INDEX.md\` 加载当前任务所需规则。保留并同时遵守本文件原有项目规则；约束加载不代表测试、硬件验证或发布已经通过。\n${PROJECT_CONSTRAINT_END}`

function decodeUtf8(content) {
  const bom = content.length >= 3 && content[0] === 0xef && content[1] === 0xbb && content[2] === 0xbf
  return { bom, text: new TextDecoder('utf-8', { fatal: true }).decode(bom ? content.subarray(3) : content) }
}

export function inspectConstraintEntry(content, source) {
  let text
  try { ({ text } = decodeUtf8(content)) }
  catch { return { governanceStatus: 'unsupported', issueCodes: ['invalid-utf8'] } }
  if (source && sha256(content) === sha256(source)) return { governanceStatus: 'current', issueCodes: [] }
  const beginCount = text.split(PROJECT_CONSTRAINT_BEGIN).length - 1, endCount = text.split(PROJECT_CONSTRAINT_END).length - 1
  if (!beginCount && !endCount) return { governanceStatus: 'project-customized', issueCodes: [] }
  if (beginCount !== 1 || endCount !== 1 || text.indexOf(PROJECT_CONSTRAINT_BEGIN) > text.indexOf(PROJECT_CONSTRAINT_END)) return { governanceStatus: 'managed-modified', issueCodes: ['managed-block-invalid'] }
  const managed = text.slice(text.indexOf(PROJECT_CONSTRAINT_BEGIN), text.indexOf(PROJECT_CONSTRAINT_END) + PROJECT_CONSTRAINT_END.length).replaceAll('\r\n', '\n')
  return managed === PROJECT_CONSTRAINT_ROUTE
    ? { governanceStatus: 'current', issueCodes: [] }
    : { governanceStatus: 'managed-modified', issueCodes: ['managed-block-changed'] }
}

export function mergeConstraintEntry(existing, source) {
  const inspected = inspectConstraintEntry(existing, source)
  if (inspected.governanceStatus === 'unsupported') throw new Error('Existing AI entry is not valid UTF-8')
  if (inspected.governanceStatus === 'managed-modified') throw new Error('Existing EmbedKit managed block differs from the supported version')
  if (inspected.governanceStatus === 'current') return existing
  const { text, bom } = decodeUtf8(existing)
  const newline = text.includes('\r\n') ? '\r\n' : '\n', prefix = text && !text.endsWith('\n') ? `${newline}${newline}` : text ? newline : ''
  const merged = Buffer.from(`${text}${prefix}${PROJECT_CONSTRAINT_ROUTE.replaceAll('\n', newline)}${newline}`, 'utf8')
  return bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), merged]) : merged
}
