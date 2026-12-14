import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { collectConstraintPackage } from './project-constraint-package.js'

const projectRoot = resolve(import.meta.dirname, '..', '..')
const runtimeRoot = join(projectRoot, 'project_files', 'docs', '嵌入式开发', 'V6.0_本地启动包', 'AI-Embedded-Constraints-V6-Runtime-MD')
const ruleRoot = join(runtimeRoot, '.ai-engineering')

const readRule = path => readFile(join(ruleRoot, ...path.split('/')), 'utf8')

test('routes serial data acquisition through the existing layered constraint framework', async () => {
  const [loading, index, software, integration, workflow] = await Promise.all([
    readRule('rules/00_规范效力与加载规则.md'),
    readRule('RULES_INDEX.md'),
    readRule('disciplines/software/嵌入式软件工程规范.md'),
    readRule('disciplines/integration/软硬件协同分析规范.md'),
    readRule('workflows/软件任务工作流.md'),
  ])
  assert.match(loading, /RULES_INDEX\.md[\s\S]*专业Profile、专业规范和一个主工作流/)
  assert.match(index, /UART、RS-232\/422\/485、Modbus、串行数据采集/)
  assert.match(index, /SW-RUNTIME-001/)
  assert.match(software, /运行模型判断门禁（`SW-RUNTIME-001`）/)
  assert.match(software, /不得默认FreeRTOS或任一厂商生态/)
  assert.match(software, /外设\/GPIO\/中断\/DMA\/定时器\/缓冲与内存资源影响/)
  assert.match(integration, /RS-232\/422\/485[\s\S]*编码前必须先形成接口与资源方案/)
  assert.match(workflow, /实现开始前必须完成方案门禁/)
})

test('keeps the routed runtime package manifest verifiable', async () => {
  const collected = await collectConstraintPackage(runtimeRoot)
  assert.ok(collected.files.has('.ai-engineering/RULES_INDEX.md'))
  assert.match(collected.files.get('.ai-engineering/VERSION.md').toString('utf8'), /规范版本：6\.1\.0/)
  const general = collected.files.get('.ai-engineering/rules/01_通用工程开发约束.md').toString('utf8')
  assert.match(general, /rg --files[\s\S]*按需读取相关片段/)
  assert.match(general, /精确检索不足以判断[\s\S]*扩大读取范围/)
})
