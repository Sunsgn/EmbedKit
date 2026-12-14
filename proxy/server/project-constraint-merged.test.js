import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PROJECT_CONSTRAINT_ROUTE } from './project-constraint-entry.js'
import { buildMergedConstraintDocument, collectMergedConstraintSources, MERGED_CONSTRAINT_PATH, MERGED_CONSTRAINT_SCHEMA } from './project-constraint-merged.js'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-merged-constraints-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function put(root, path, content) {
  const target = join(root, ...path.split('/'))
  await mkdir(join(target, '..'), { recursive: true })
  await writeFile(target, content)
}

test('collects supported sources in stable order and builds separated deterministic rules', async t => {
  const root = await fixture(t)
  await put(root, 'CLAUDE.md', '# Claude project rule\n')
  await put(root, 'AGENTS.md', '# Codex project rule\n')
  await put(root, '.github/copilot-instructions.md', '# Copilot project rule\n')
  const sources = await collectMergedConstraintSources(root)
  assert.deepEqual(sources.map(item => item.path), ['AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md'])
  const first = buildMergedConstraintDocument(sources), second = buildMergedConstraintDocument(sources)
  assert.equal(first, second)
  assert.match(first, /# AI 合并约束/)
  assert.match(first, /项目专属约束来源：AGENTS\.md[\s\S]*Codex project rule/)
  assert.match(first, /EmbedKit 通用约束（EMBEDKIT-GENERAL）/)
  assert.match(first, /导入工程只建立安全目录关联并生成合并约束/)
  assert.match(first, /只有用户当前任务命中相应专业时/)
  assert.match(first, /先给出运行或设计模型、资源影响、阻塞性未知项、方案和验证方法/)
  assert.match(first, /优先用文件名、目录和符号检索定位目标[\s\S]*不得省略必要证据或门禁/)
  assert.match(first, /合并与冲突规则（MERGE）/)
  assert.match(first, /文件型工具适配入口（EMBEDKIT-FILE-ADAPTERS）/)
  assert.match(first, /运行时提示注入与文件匹配是相互独立的加载通道/)
  assert.match(first, /不代表 EmbedKit AI CLI 的运行时提示注入不可用/)
  assert.equal(MERGED_CONSTRAINT_PATH, '.ai/MERGED_CONSTRAINTS.md')
  assert.equal(MERGED_CONSTRAINT_SCHEMA, 'embedkit.merged-ai-constraints/v4')
})

test('separates package-identical client adapters from project-owned rules', async t => {
  const root = await fixture(t)
  const adapter = Buffer.from('# Claude routing only\n')
  await put(root, 'AGENTS.md', '# Board-specific project rule\n')
  await put(root, 'CLAUDE.md', Buffer.from('\ufeff# Claude routing only\r\n'))
  const sources = await collectMergedConstraintSources(root, { managedSourceFiles: new Map([['CLAUDE.md', adapter]]) })
  assert.deepEqual(sources.map(item => [item.path, item.classification]), [['AGENTS.md', 'project-owned'], ['CLAUDE.md', 'embedkit-adapter']])
  const merged = buildMergedConstraintDocument(sources)
  assert.match(merged, /项目专属约束来源：AGENTS\.md[\s\S]*Board-specific project rule/)
  assert.match(merged, /文件型工具适配入口（EMBEDKIT-FILE-ADAPTERS）[\s\S]*`CLAUDE\.md`/)
  assert.doesNotMatch(merged, /Claude routing only/)
})

test('removes only a known legacy EmbedKit block while retaining the source identity', async t => {
  const root = await fixture(t)
  await put(root, 'AGENTS.md', `# Project-only rule\n\n${PROJECT_CONSTRAINT_ROUTE}\n`)
  const sources = await collectMergedConstraintSources(root)
  assert.equal(sources.length, 1)
  assert.equal(sources[0].content, '# Project-only rule')
  assert.doesNotMatch(buildMergedConstraintDocument(sources), /EMBEDKIT-AI-CONSTRAINTS:BEGIN/)
  await put(root, 'AGENTS.md', `${PROJECT_CONSTRAINT_ROUTE}\n`)
  const managedOnly = await collectMergedConstraintSources(root)
  assert.equal(managedOnly.length, 1)
  assert.equal(managedOnly[0].content, '')
  assert.equal(managedOnly[0].classification, 'embedkit-adapter')
})

test('fails closed for modified markers, invalid UTF-8 and source size limits', async t => {
  const root = await fixture(t)
  await put(root, 'AGENTS.md', PROJECT_CONSTRAINT_ROUTE.replace('schema=1', 'schema=2'))
  await assert.rejects(collectMergedConstraintSources(root), /managed block (?:differs|is invalid)/)
  await put(root, 'AGENTS.md', Buffer.from([0xff, 0xfe]))
  await assert.rejects(collectMergedConstraintSources(root), /not valid UTF-8/)
  await put(root, 'AGENTS.md', '12345')
  await assert.rejects(collectMergedConstraintSources(root, { maxFileBytes: 4 }), /exceeds 4 bytes/)
  await put(root, 'CLAUDE.md', '67890')
  await assert.rejects(collectMergedConstraintSources(root, { maxTotalBytes: 9 }), /sources exceed 9 bytes/)
  await assert.rejects(collectMergedConstraintSources(root, { managedSourceFiles: {} }), /must be provided as a Map/)
})

test('recursively audits referenced rules, terminates cycles, and reports platform drift', async t => {
  const root = await fixture(t)
  await put(root, 'AGENTS.md', '# Entry\n\nRead `.ai/platform/AGENTS.platform.md`.\n')
  await put(root, 'CLAUDE.md', '# Entry\n\nRead `.ai/platform/CLAUDE.platform.md`.\n')
  await put(root, '.ai/platform/AGENTS.platform.md', '# Agent\n\n不得在源码中明文存储凭据。Read `CLAUDE.platform.md`.\n')
  await put(root, '.ai/platform/CLAUDE.platform.md', '# Claude\n\n可以在源码中明文存储凭据。Read `AGENTS.platform.md`.\n')

  const sources = await collectMergedConstraintSources(root)
  assert.deepEqual(sources.audit.references.map(item => item.path), ['.ai/platform/AGENTS.platform.md', '.ai/platform/CLAUDE.platform.md'])
  assert.ok(sources.audit.findings.some(item => item.code === 'platform-adapter-drift' && item.severity === 'review'))
  assert.ok(sources.audit.findings.some(item => item.code === 'security-directive-conflict' && item.severity === 'blocking'))
  const merged = buildMergedConstraintDocument(sources)
  assert.match(merged, /引用规则审计（REFERENCED-RULES）/)
  assert.match(merged, /platform-adapter-drift/)
  assert.match(merged, /security-directive-conflict/)
})

test('redacts plaintext credentials and never copies their values to the merged document', async t => {
  const root = await fixture(t)
  const syntheticSecret = 'synthetic-secret-value-1234567890'
  await put(root, 'AGENTS.md', `# Unsafe entry\n\nAuthorization: Bearer ${syntheticSecret}\n`)
  const sources = await collectMergedConstraintSources(root)
  assert.equal(sources[0].classification, 'project-owned-sensitive')
  assert.ok(sources.audit.findings.some(item => item.code === 'plaintext-bearer-credential' && item.path === 'AGENTS.md' && item.line === 3))
  const merged = buildMergedConstraintDocument(sources)
  assert.doesNotMatch(merged, new RegExp(syntheticSecret))
  assert.match(merged, /AGENTS\.md:3/)
  assert.match(merged, /值已脱敏且未复制/)
})

test('does not read references outside the selected project', async t => {
  const root = await fixture(t)
  await put(root, 'AGENTS.md', '# Entry\n\nRead `../outside.md`; patterns such as `*.platform.md` are not direct references.\n')
  const sources = await collectMergedConstraintSources(root)
  assert.equal(sources.audit.references.length, 0)
  assert.ok(sources.audit.findings.some(item => item.code === 'reference-outside-project' && item.severity === 'blocking'))
  assert.equal(sources.audit.findings.some(item => item.code === 'missing-reference'), false)
})

test('reports missing referenced rules as unknown review items', async t => {
  const root = await fixture(t)
  await put(root, 'AGENTS.md', '# Entry\n\nRead `.ai/rules/not-yet-provided.md`.\n')
  const sources = await collectMergedConstraintSources(root)
  assert.deepEqual(sources.audit.references, new Array())
  assert.ok(sources.audit.findings.some(item => item.code === 'missing-reference' && item.severity === 'review' && item.path === '.ai/rules/not-yet-provided.md'))
  const merged = buildMergedConstraintDocument(sources)
  assert.match(merged, /\*\*REVIEW\*\* · `missing-reference` · `.ai\/rules\/not-yet-provided\.md`/)
})
