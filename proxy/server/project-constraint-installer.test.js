import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createProjectConstraintInstaller } from './project-constraint-installer.js'

const hash = value => createHash('sha256').update(value).digest('hex')

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'embedkit-constraint-install-')), source = join(base, 'source'), project = join(base, 'project')
  t.after(() => rm(base, { recursive: true, force: true }))
  const files = new Map([
    ['AGENTS.md', Buffer.from('# Package entry\n')],
    ['README.md', Buffer.from('# Package readme\n')],
    ['.github/copilot-instructions.md', Buffer.from('# Copilot entry\n')],
    ['.ai-engineering/rules/rule.md', Buffer.from('# Rule\n')],
  ])
  for (const [path, content] of files) { const target = join(source, ...path.split('/')); await mkdir(join(target, '..'), { recursive: true }); await writeFile(target, content) }
  const rows = [...files].sort(([a], [b]) => a.localeCompare(b)).map(([path, content]) => `| \`${path}\` | \`${hash(content)}\` |`).join('\n')
  const manifest = join(source, '.ai-engineering', 'installation', 'PACKAGE_MANIFEST.md')
  await mkdir(join(manifest, '..'), { recursive: true }); await writeFile(manifest, `# Manifest\n\n| 相对路径 | SHA-256 |\n|---|---|\n${rows}\n`)
  await mkdir(project)
  const installer = createProjectConstraintInstaller({ sourceRoot: source, getSelection: id => { assert.equal(id, 'project-1'); return { kind: 'directory', path: project } } })
  return { installer, project, source }
}

test('installs the verified package without replacing the project README and rolls it back', async t => {
  const { installer, project } = await fixture(t)
  await writeFile(join(project, 'README.md'), '# User project\n')
  const installed = await installer.install({ selectionId: 'project-1' })
  assert.match(await readFile(join(project, 'AGENTS.md'), 'utf8'), /Package entry/)
  assert.equal(await readFile(join(project, 'README.md'), 'utf8'), '# User project\n')
  assert.equal(await readFile(join(project, '.ai-engineering', 'rules', 'rule.md'), 'utf8'), '# Rule\n')
  await installer.rollback(installed.operationId)
  assert.deepEqual(await readdir(project), ['README.md'])
})

test('general mode installs only AGENTS and generic constraint documents', async t => {
  const { installer, project } = await fixture(t)
  const installed = await installer.install({ selectionId: 'project-1', mode: 'general' })
  assert.equal(installed.mode, 'general')
  assert.match(await readFile(join(project, 'AGENTS.md'), 'utf8'), /通用工程约束入口/)
  assert.match(await readFile(join(project, 'AGENTS.md'), 'utf8'), /rules\/rule\.md/)
  assert.equal(await readFile(join(project, '.ai-engineering', 'rules', 'rule.md'), 'utf8').catch(() => null), null)
  assert.equal(await readFile(join(project, '.ai-engineering', 'RULES_INDEX.md'), 'utf8').catch(() => null), null)
  assert.equal(await readFile(join(project, '.github', 'copilot-instructions.md'), 'utf8').catch(() => null), null)
  assert.deepEqual(await readdir(project), ['AGENTS.md'])
  await installer.rollback(installed.operationId)
  assert.deepEqual(await readdir(project), [])
})

test('merges a marked route into an existing AI entry and restores exact bytes', async t => {
  const { installer, project } = await fixture(t), original = '# User rules\r\n\r\nKeep this.\r\n'
  await writeFile(join(project, 'AGENTS.md'), original)
  const installed = await installer.install({ selectionId: 'project-1' }), merged = await readFile(join(project, 'AGENTS.md'), 'utf8')
  assert.match(merged, /Keep this\.[\s\S]*EMBEDKIT-AI-CONSTRAINTS:BEGIN/)
  await installer.rollback(installed.operationId)
  assert.equal(await readFile(join(project, 'AGENTS.md'), 'utf8'), original)
})

test('entry-only import preserves source rules and creates one merged file under .ai', async t => {
  const { installer, project } = await fixture(t)
  const original = '# Existing project rule\r\n'
  await writeFile(join(project, 'AGENTS.md'), original)
  const installed = await installer.install({ selectionId: 'project-1', entryOnly: true })
  assert.equal(installed.mode, 'entry-only')
  assert.equal(installed.createdFiles, 1)
  assert.deepEqual((await readdir(project)).sort(), ['.ai', 'AGENTS.md'])
  assert.equal(await readFile(join(project, 'AGENTS.md'), 'utf8'), original)
  const entry = await readFile(join(project, '.ai', 'MERGED_CONSTRAINTS.md'), 'utf8')
  assert.match(entry, /项目专属约束（PROJECT-OWNED）/)
  assert.match(entry, /EmbedKit 通用约束（EMBEDKIT-GENERAL）/)
  assert.match(entry, /合并与冲突规则（MERGE）/)
  assert.match(entry, /Existing project rule/)
  const repeated = await installer.install({ selectionId: 'project-1', entryOnly: true })
  assert.equal(repeated.createdFiles, 0)
  assert.equal(repeated.updatedEntries, 0)
  assert.equal(repeated.unchangedFiles, 1)
  await installer.rollback(repeated.operationId)
  await installer.rollback(installed.operationId)
  assert.deepEqual(await readdir(project), ['AGENTS.md'])
  assert.equal(await readFile(join(project, 'AGENTS.md'), 'utf8'), original)
})

test('entry-only import lists newline-normalized package entries as adapters instead of project rules', async t => {
  const { installer, project } = await fixture(t)
  await mkdir(join(project, '.github'), { recursive: true })
  await writeFile(join(project, 'AGENTS.md'), '# Board-specific rule\n')
  await writeFile(join(project, '.github', 'copilot-instructions.md'), '\ufeff# Copilot entry\r\n')
  await installer.install({ selectionId: 'project-1', entryOnly: true })
  const merged = await readFile(join(project, '.ai', 'MERGED_CONSTRAINTS.md'), 'utf8')
  assert.match(merged, /项目专属约束来源：AGENTS\.md[\s\S]*Board-specific rule/)
  assert.match(merged, /文件型工具适配入口（EMBEDKIT-FILE-ADAPTERS）[\s\S]*`\.github\/copilot-instructions\.md`/)
  assert.doesNotMatch(merged, /Copilot entry/)
})

test('fails before writing when an installed constraint body conflicts', async t => {
  const { installer, project } = await fixture(t)
  await mkdir(join(project, '.ai-engineering', 'rules'), { recursive: true }); await writeFile(join(project, '.ai-engineering', 'rules', 'rule.md'), '# User-owned different rule\n')
  await assert.rejects(installer.install({ selectionId: 'project-1' }), /Constraint package conflict/)
  assert.deepEqual((await readdir(project)).sort(), ['.ai-engineering'])
  assert.equal(await readFile(join(project, '.ai-engineering', 'rules', 'rule.md'), 'utf8'), '# User-owned different rule\n')
})

test('fails before writing when the package no longer matches its manifest', async t => {
  const { installer, project, source } = await fixture(t)
  await writeFile(join(source, '.ai-engineering', 'rules', 'rule.md'), '# Changed after release\n')
  await assert.rejects(installer.install({ selectionId: 'project-1' }), /hash mismatch/)
  assert.deepEqual(await readdir(project), [])
})

test('refuses rollback after a user changes an installed file', async t => {
  const { installer, project } = await fixture(t), installed = await installer.install({ selectionId: 'project-1' })
  await writeFile(join(project, 'AGENTS.md'), '# User changed after install\n')
  await assert.rejects(installer.rollback(installed.operationId), /changed; rollback stopped/)
  assert.equal(await readFile(join(project, 'AGENTS.md'), 'utf8'), '# User changed after install\n')
})
