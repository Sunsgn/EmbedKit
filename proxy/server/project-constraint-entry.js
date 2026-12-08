import { TextDecoder } from 'node:util'
import { sha256 } from './project-constraint-package.js'

export const PROJECT_CONSTRAINT_ENTRY_FILES = new Set(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'AI-INSTRUCTIONS.md', '.github/copilot-instructions.md'])
export const PROJECT_CONSTRAINT_BEGIN = '<!-- EMBEDKIT-AI-CONSTRAINTS:BEGIN schema=1 -->'
export const PROJECT_CONSTRAINT_END = '<!-- EMBEDKIT-AI-CONSTRAINTS:END -->'
export const PROJECT_CONSTRAINT_LEGACY_ROUTE = `${PROJECT_CONSTRAINT_BEGIN}\n## EmbedKit AI 嵌入式工程约束\n\n开始或继续开发前，读取 \`.ai-engineering/rules/00_规范效力与加载规则.md\`，再按 \`.ai-engineering/RULES_INDEX.md\` 加载当前任务所需规则。保留并同时遵守本文件原有项目规则；约束加载不代表测试、硬件验证或发布已经通过。\n${PROJECT_CONSTRAINT_END}`
export const PROJECT_CONSTRAINT_ROUTE = `${PROJECT_CONSTRAINT_BEGIN}
## EmbedKit AI 约束分类与执行规则

### 项目专属约束（PROJECT-OWNED）

- 本文件中此受管块之外的原有内容均属于当前项目专属约束，必须原样保留并仅在本项目及其适用作用域内生效。
- 芯片、板卡、引脚、电压、工具链、RTOS、协议、构建入口、测试阈值和业务规则只能取自当前项目证据；缺失项标记为 \`UNKNOWN\`，不得用常见经验补齐。
- 修改前先检查项目现有实现、局部规则、Git 状态和用户未提交改动，不得覆盖、弱化或删除已有能力。

### EmbedKit 通用约束（EMBEDKIT-GENERAL）

- 产品能力保持平台无关，兼容裸机、事件驱动、多种 RTOS、不同芯片、IDE、工具链和操作系统；差异进入适配器，不写死在通用模型或页面中。
- 结论必须保留文件、行号、输入、版本、计算依据、可信度和未知项；静态推测、自动化测试与真实设备验证必须明确区分。
- 本地源码、固件、MAP、日志和设备数据默认仅在本地处理；外部上传、危险硬件操作、Git 推送、发布和生产切换必须另行明确授权。
- 所有输入、日志、队列、文件和长任务必须有上限、超时、取消、失败分类、资源释放和恢复路径；未知格式安全降级并保留原始证据。
- 持久化数据、导入导出和接口必须版本化并兼容旧数据；修改后执行定向测试和受影响回归，通过后仅提交本次相关文件作为可回退 Git 检查点。
- 功能完成必须覆盖真实输入、正常与失败路径、状态保存、证据、结果导出或复用、能力边界和恢复方法；仅入口、静态页面、Mock 或单一成功样例不算完成。

### 合并与冲突规则（MERGE）

1. 同时满足项目专属约束与 EmbedKit 通用约束，取两者交集；项目规则更具体时在其作用域内优先，但不得放宽安全、事实和证据底线。
2. 每项关键决定标明来源：\`PROJECT\`、\`EMBEDKIT-GENERAL\`、\`MERGED\` 或 \`CONFLICT\`，并给出相对路径、标题或其他可定位证据。
3. 两类约束无法同时满足时停止依赖该结论的写入或危险操作，列出双方内容、影响和建议，由用户裁决；不得静默选择一方。
4. 用户临时裁决只绑定当前任务，除非用户明确要求，不得自动改写为永久项目规则。

开始任务时先读取本文件全部内容并按以上分类合并执行。规则加载不代表构建、测试、硬件验证、发布或生产批准已经通过。
${PROJECT_CONSTRAINT_END}`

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
  if (managed === PROJECT_CONSTRAINT_ROUTE) return { governanceStatus: 'current', issueCodes: new Array() }
  if (managed === PROJECT_CONSTRAINT_LEGACY_ROUTE) return { governanceStatus: 'legacy-recognized', issueCodes: ['managed-block-upgrade-available'] }
  return { governanceStatus: 'managed-modified', issueCodes: ['managed-block-changed'] }
}

export function mergeConstraintEntry(existing, source) {
  const inspected = inspectConstraintEntry(existing, source)
  if (inspected.governanceStatus === 'unsupported') throw new Error('Existing AI entry is not valid UTF-8')
  if (inspected.governanceStatus === 'managed-modified') throw new Error('Existing EmbedKit managed block differs from the supported version')
  if (inspected.governanceStatus === 'current') return existing
  const { text, bom } = decodeUtf8(existing)
  const newline = text.includes('\r\n') ? '\r\n' : '\n', prefix = text && !text.endsWith('\n') ? `${newline}${newline}` : text ? newline : ''
  const mergedText = inspected.governanceStatus === 'legacy-recognized'
    ? text.replace(PROJECT_CONSTRAINT_LEGACY_ROUTE.replaceAll('\n', newline), PROJECT_CONSTRAINT_ROUTE.replaceAll('\n', newline))
    : `${text}${prefix}${PROJECT_CONSTRAINT_ROUTE.replaceAll('\n', newline)}${newline}`
  const merged = Buffer.from(mergedText, 'utf8')
  return bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), merged]) : merged
}
