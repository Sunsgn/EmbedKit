import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PROJECT_CONSTRAINT_ROUTE } from './project-constraint-entry.js'
import { createProjectConstraintAuditor } from './project-constraint-auditor.js'

const hash = value => createHash('sha256').update(value).digest('hex')

async function writeTree(root, files) {
  for (const [path, content] of files) {
    const target = join(root, ...path.split('/'))
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, content)
  }
}

async function snapshot(root) {
  const records = Array()
  async function visit(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) records.push(`${path}:link`)
      else if (entry.isDirectory()) { records.push(`${path}:directory`); await visit(join(directory, entry.name), path) }
      else records.push(`${path}:file:${hash(await readFile(join(directory, entry.name)))}`)
    }
  }
  await visit(root)
  return records.sort()
}

async function fixture(t, options = {}) {
  const base = await mkdtemp(join(tmpdir(), 'embedkit-constraint-audit-'))
  const source = join(base, 'source'), project = join(base, 'project')
  t.after(() => rm(base, { recursive: true, force: true }))
  await mkdir(source); await mkdir(project)
  const sourceFiles = new Map([
    ['AGENTS.md', Buffer.from(`${PROJECT_CONSTRAINT_ROUTE}\n`)],
    ['CLAUDE.md', Buffer.from(`${PROJECT_CONSTRAINT_ROUTE}\n`)],
    ['README.md', Buffer.from('# Package documentation\n')],
    ['.ai-engineering/RULES_INDEX.md', Buffer.from('# Rules\n')],
    ['.ai-engineering/rules/base.md', Buffer.from('# Base\n')],
  ])
  await writeTree(source, sourceFiles)
  const rows = [...sourceFiles].sort(([left], [right]) => left.localeCompare(right)).map(([path, content]) => `| \`${path}\` | \`${hash(content)}\` |`).join('\n')
  await writeTree(source, new Map([['.ai-engineering/installation/PACKAGE_MANIFEST.md', Buffer.from(`# Manifest\n\n| Path | SHA-256 |\n|---|---|\n${rows}\n`)]]))
  let clock = Date.parse('2026-12-08T00:00:00.000Z')
  const getSelection = (id, kind) => {
    assert.equal(kind, 'directory')
    if (id !== 'authorized-project') throw new Error('selection missing')
    return { path: project }
  }
  const auditor = createProjectConstraintAuditor({ sourceRoot: source, getSelection, now: () => clock, toolVersion: 'test', ...options })
  return { auditor, project, sourceFiles, advance: milliseconds => { clock += milliseconds } }
}

test('audits an empty authorized project without writing files or exposing its absolute path', async t => {
  const { auditor, project } = await fixture(t)
  const before = await snapshot(project), result = await auditor.audit({ selectionId: 'authorized-project' }), after = await snapshot(project)
  assert.deepEqual(after, before)
  assert.equal(result.schema, 'embedkit.constraint-project-audit')
  assert.equal(result.schemaVersion, 1)
  assert.equal(result.status, 'ready')
  assert.equal(result.canPlan, true)
  assert.equal(result.parentScope.status, 'not-authorized')
  assert.equal(result.tool.version, 'test')
  assert.match(result.packageDigest, /^[a-f0-9]{64}$/)
  assert.match(result.rootIdentity, /^[a-f0-9]{64}$/)
  assert.ok(result.items.every(item => item.governanceStatus === 'missing'))
  assert.equal(JSON.stringify(result).includes(project), false)
  assert.deepEqual(auditor.get(result.auditId), result)
})

test('classifies current, customized, modified, unknown, invalid UTF-8, and extra objects', async t => {
  const { auditor, project, sourceFiles } = await fixture(t)
  await writeTree(project, new Map([
    ['.ai-engineering/RULES_INDEX.md', sourceFiles.get('.ai-engineering/RULES_INDEX.md')],
    ['.ai-engineering/rules/base.md', sourceFiles.get('.ai-engineering/rules/base.md')],
    ['.ai-engineering/local-rule.md', Buffer.from('# Local unknown rule\n')],
    ['AGENTS.md', Buffer.from(`${PROJECT_CONSTRAINT_ROUTE.replace('开始任务时', '修改后的受管区域')}\n`)],
    ['CLAUDE.md', Buffer.from('# Project instructions\n')],
    ['.mcp.json', Buffer.from('{"mcpServers":{"embedkit":{}}}\n')],
    ['.codex/config.toml', Buffer.from([0xff, 0xfe, 0xfd])],
  ]))
  const result = await auditor.audit({ selectionId: 'authorized-project' })
  const byPath = new Map(result.items.map(item => [item.path, item]))
  assert.equal(byPath.get('.ai-engineering/RULES_INDEX.md').governanceStatus, 'current')
  assert.equal(byPath.get('CLAUDE.md').governanceStatus, 'project-customized')
  assert.equal(byPath.get('AGENTS.md').governanceStatus, 'managed-modified')
  assert.equal(byPath.get('.mcp.json').governanceStatus, 'legacy-unknown')
  assert.equal(byPath.get('.codex/config.toml').governanceStatus, 'unsupported')
  assert.equal(byPath.get('.ai-engineering/local-rule.md').governanceStatus, 'legacy-unknown')
  assert.equal(result.status, 'blocked')
  assert.equal(result.canPlan, false)
  assert.ok(result.summary.blocking >= 4)
})

test('does not follow a linked constraint parent', async t => {
  const { auditor, project } = await fixture(t)
  const outside = join(project, '..', 'outside')
  await mkdir(outside); await writeFile(join(outside, 'RULES_INDEX.md'), 'secret outside content')
  try { await symlink(outside, join(project, '.ai-engineering'), process.platform === 'win32' ? 'junction' : 'dir') }
  catch (error) { if (error?.code === 'EPERM') return t.skip('Creating a directory link is not permitted in this environment'); throw error }
  const result = await auditor.audit({ selectionId: 'authorized-project' })
  assert.equal(result.status, 'blocked')
  assert.ok(result.items.some(item => item.issueCodes.includes('unsafe-parent-path') || item.issueCodes.includes('symbolic-link')))
  assert.equal(JSON.stringify(result).includes('secret outside content'), false)
})

test('returns bounded structured failures for authorization, size, depth, and expiry', async t => {
  const unauthorized = await fixture(t)
  await assert.rejects(unauthorized.auditor.audit({ selectionId: 'unknown' }), error => error.code === 'SELECTION_NOT_AUTHORIZED' && error.status === 403)

  const sizeLimited = await fixture(t, { maxFileBytes: 2 })
  await writeFile(join(sizeLimited.project, 'AGENTS.md'), '# larger than two bytes\n')
  const sizeResult = await sizeLimited.auditor.audit({ selectionId: 'authorized-project' })
  assert.equal(sizeResult.items.find(item => item.path === 'AGENTS.md').governanceStatus, 'unsupported')
  assert.ok(sizeResult.items.find(item => item.path === 'AGENTS.md').issueCodes.includes('file-size-limit'))

  const depthLimited = await fixture(t, { maxDepth: 1 })
  await mkdir(join(depthLimited.project, 'one', 'two'), { recursive: true })
  await assert.rejects(depthLimited.auditor.audit({ selectionId: 'authorized-project' }), error => error.code === 'AUDIT_DEPTH_LIMIT')

  const expiring = await fixture(t, { auditTtlMs: 10 })
  const audit = await expiring.auditor.audit({ selectionId: 'authorized-project' })
  expiring.advance(11)
  assert.throws(() => expiring.auditor.get(audit.auditId), error => error.code === 'AUDIT_NOT_FOUND')
  assert.throws(() => expiring.auditor.get('bad-id'), error => error.code === 'INVALID_AUDIT_ID')
})

test('reports case-equivalent package roots as conflicts where the filesystem permits both', async t => {
  const { auditor, project } = await fixture(t)
  await mkdir(join(project, '.AI-engineering'))
  const names = await readdir(project)
  if (!names.includes('.AI-engineering')) return t.skip('Filesystem does not preserve case-equivalent sibling directories')
  const probe = '.embedkit-case-probe'
  await writeFile(join(project, '.AI-engineering', probe), 'probe')
  try {
    if ((await readdir(join(project, '.ai-engineering'))).includes(probe)) return t.skip('Filesystem does not preserve case-equivalent sibling directories')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  const result = await auditor.audit({ selectionId: 'authorized-project' })
  assert.ok(result.items.some(item => item.issueCodes.includes('case-collision') && item.governanceStatus === 'conflict'))
})
