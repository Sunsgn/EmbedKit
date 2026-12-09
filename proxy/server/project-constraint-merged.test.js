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
  assert.match(first, /合并与冲突规则（MERGE）/)
  assert.equal(MERGED_CONSTRAINT_PATH, '.ai/MERGED_CONSTRAINTS.md')
  assert.equal(MERGED_CONSTRAINT_SCHEMA, 'embedkit.merged-ai-constraints/v2')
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
  assert.match(merged, /工具适配入口（EMBEDKIT-ADAPTERS）[\s\S]*`CLAUDE\.md`/)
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
