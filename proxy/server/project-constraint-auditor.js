import { randomUUID } from 'node:crypto'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { TextDecoder } from 'node:util'
import { PROJECT_CONSTRAINT_ENTRY_FILES, inspectConstraintEntry } from './project-constraint-entry.js'
import { MERGED_CONSTRAINT_PATH } from './project-constraint-merged.js'
import { collectConstraintPackage, sha256 } from './project-constraint-package.js'

const CLIENT_CONFIGS = new Map([
  ['.mcp.json', 'shared-config'],
  ['.gemini/settings.json', 'client-managed'],
  ['.codex/config.toml', 'client-managed'],
])
const SKIP_DIRECTORIES = new Set(['.git', '.hg', '.svn', 'node_modules', 'dist', 'build', 'out', '.cache', '.tmp', '.work', '.worktrees'])
const BLOCKING_STATUSES = new Set(['legacy-unknown', 'managed-modified', 'conflict', 'unsupported'])
const toPosix = value => value.split(sep).join('/')

function textMetadata(content) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(content)
    return { encoding: 'utf-8', bom: content.length >= 3 && content[0] === 0xef && content[1] === 0xbb && content[2] === 0xbf, newline: text.includes('\r\n') ? 'crlf' : 'lf' }
  } catch { return { encoding: 'unsupported' } }
}

async function info(path) { try { return await lstat(path) } catch (error) { if (error?.code === 'ENOENT') return null; throw error } }

async function inspectDirectPath(root, relativePath) {
  let current = root
  const segments = relativePath.split('/').filter(Boolean)
  for (let index = 0; index < segments.length; index += 1) {
    current = join(current, segments[index])
    const stat = await info(current)
    if (!stat) return { stat: null, blockedAt: null }
    if (stat.isSymbolicLink() && index < segments.length - 1) return { stat: null, blockedAt: segments.slice(0, index + 1).join('/') }
    if (index < segments.length - 1 && !stat.isDirectory()) return { stat: null, blockedAt: segments.slice(0, index + 1).join('/') }
    if (index === segments.length - 1) return { stat, blockedAt: null }
  }
  return { stat: await info(root), blockedAt: null }
}

export class ProjectConstraintAuditError extends Error {
  constructor(code, message, status = 400) { super(message); this.name = 'ProjectConstraintAuditError'; this.code = code; this.status = status }
}

export function createProjectConstraintAuditor({ sourceRoot, getSelection, now = Date.now, toolVersion = 'unknown', auditTtlMs = 15 * 60 * 1000, maxAudits = 32, maxTargets = 256, maxEntries = 10_000, maxDepth = 16, maxFileBytes = 1024 * 1024, maxTotalBytes = 16 * 1024 * 1024 } = {}) {
  if (!sourceRoot || typeof getSelection !== 'function') throw new Error('Constraint auditor requires a package source and authorized directory selections')
  if (![auditTtlMs, maxAudits, maxTargets, maxEntries, maxDepth, maxFileBytes, maxTotalBytes].every(Number.isSafeInteger) || auditTtlMs < 1 || maxAudits < 1 || maxTargets < 1 || maxEntries < 1 || maxDepth < 1 || maxFileBytes < 1 || maxTotalBytes < 1) throw new Error('Constraint auditor limits must be positive safe integers')
  const audits = new Map()
  const pruneExpired = () => { const timestamp = now(); for (const [id, record] of audits) if (Date.parse(record.result.expiresAt) <= timestamp) audits.delete(id) }
  const reserveAuditSlot = () => { pruneExpired(); while (audits.size >= maxAudits) audits.delete(audits.keys().next().value) }

  async function audit({ selectionId } = {}) {
    if (typeof selectionId !== 'string' || !selectionId) throw new ProjectConstraintAuditError('INVALID_SELECTION', 'A directory selection is required')
    let selection
    try { selection = getSelection(selectionId, 'directory') }
    catch { throw new ProjectConstraintAuditError('SELECTION_NOT_AUTHORIZED', 'Directory selection is missing, expired, or not authorized', 403) }
    const root = resolve(selection.path), rootInfo = await lstat(root)
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new ProjectConstraintAuditError('UNSAFE_PROJECT_ROOT', 'Selected project root is not a direct directory')
    const canonicalRoot = await realpath(root), { files, packageDigest } = await collectConstraintPackage(resolve(sourceRoot))
    const targets = new Map(), rootEntries = await readdir(root, { withFileTypes: true })
    let visitedEntries = rootEntries.length, totalBytes = 0
    const rootNames = new Map()
    for (const item of rootEntries) {
      const key = item.name.toLocaleLowerCase('en-US')
      const names = rootNames.get(key) || []
      names.push(item.name); rootNames.set(key, names)
    }

    const addTarget = async (relativePath, owner, semanticRole, source = null, extraIssues = []) => {
      if (targets.has(relativePath)) return
      if (targets.size >= maxTargets) throw new ProjectConstraintAuditError('AUDIT_TARGET_LIMIT', `Constraint audit exceeds ${maxTargets} targets`)
      const target = join(root, ...relativePath.split('/')), inspectedPath = await inspectDirectPath(root, relativePath), stat = inspectedPath.stat
      if (inspectedPath.blockedAt) {
        targets.set(relativePath, { path: relativePath, owner, semanticRole, governanceStatus: 'unsupported', kind: 'indirect-path', byteLength: 0, issueCodes: [...new Set([...extraIssues, 'unsafe-parent-path'])] })
        return
      }
      if (!stat) { targets.set(relativePath, { path: relativePath, owner, semanticRole, governanceStatus: extraIssues.length ? 'conflict' : 'missing', kind: 'missing', byteLength: 0, issueCodes: extraIssues }); return }
      if (stat.isSymbolicLink()) { targets.set(relativePath, { path: relativePath, owner, semanticRole, governanceStatus: 'unsupported', kind: 'symbolic-link', byteLength: 0, issueCodes: [...extraIssues, 'symbolic-link'] }); return }
      if (!stat.isFile()) { targets.set(relativePath, { path: relativePath, owner, semanticRole, governanceStatus: 'unsupported', kind: stat.isDirectory() ? 'directory' : 'special', byteLength: 0, issueCodes: [...extraIssues, 'not-a-file'] }); return }
      if (stat.size > maxFileBytes) { targets.set(relativePath, { path: relativePath, owner, semanticRole, governanceStatus: 'unsupported', kind: 'file', byteLength: stat.size, issueCodes: [...extraIssues, 'file-size-limit'] }); return }
      totalBytes += stat.size
      if (totalBytes > maxTotalBytes) throw new ProjectConstraintAuditError('AUDIT_BYTE_LIMIT', `Constraint audit exceeds ${maxTotalBytes} bytes`)
      const content = await readFile(target), metadata = textMetadata(content)
      let governanceStatus = source ? (sha256(content) === sha256(source) ? 'current' : 'legacy-unknown') : owner === 'legacy-unknown' ? 'legacy-unknown' : 'project-customized'
      let issueCodes = [...extraIssues]
      if (PROJECT_CONSTRAINT_ENTRY_FILES.has(relativePath)) {
        const inspected = inspectConstraintEntry(content, source); governanceStatus = inspected.governanceStatus; issueCodes.push(...inspected.issueCodes)
      } else if (CLIENT_CONFIGS.has(relativePath) && /embedkit/i.test(content.toString('utf8'))) {
        governanceStatus = 'legacy-unknown'; issueCodes.push('unowned-embedkit-client-config')
      } else if (metadata.encoding === 'unsupported') {
        governanceStatus = 'unsupported'; issueCodes.push('invalid-utf8')
      }
      if (extraIssues.length) governanceStatus = 'conflict'
      targets.set(relativePath, { path: relativePath, owner, semanticRole, governanceStatus, kind: 'file', byteLength: stat.size, sha256: sha256(content), ...metadata, issueCodes: [...new Set(issueCodes)] })
    }

    for (const [relativePath, source] of files) {
      if (relativePath === 'README.md') continue
      if (!relativePath.startsWith('.ai-engineering/') && !PROJECT_CONSTRAINT_ENTRY_FILES.has(relativePath)) continue
      const first = relativePath.split('/')[0], actualNames = rootNames.get(first.toLocaleLowerCase('en-US')) || []
      const issues = actualNames.some(name => name !== first) ? ['case-collision'] : []
      await addTarget(relativePath, relativePath.startsWith('.ai-engineering/') ? 'package-managed' : 'project-owned', relativePath.startsWith('.ai-engineering/') ? 'constraint-package' : 'ai-entry', source, issues)
    }
    for (const relativePath of PROJECT_CONSTRAINT_ENTRY_FILES) {
      if (targets.has(relativePath)) continue
      const first = relativePath.split('/')[0], actualNames = rootNames.get(first.toLocaleLowerCase('en-US')) || []
      const issues = actualNames.some(name => name !== first) ? ['case-collision'] : []
      await addTarget(relativePath, 'project-owned', 'ai-entry', null, issues)
    }
    await addTarget(MERGED_CONSTRAINT_PATH, 'package-managed', 'merged-ai-constraints')
    for (const [relativePath, role] of CLIENT_CONFIGS) await addTarget(relativePath, role, 'client-config')

    const packageRoot = join(root, '.ai-engineering')
    const packageInfo = await info(packageRoot)
    if (packageInfo?.isSymbolicLink()) await addTarget('.ai-engineering', 'legacy-unknown', 'constraint-package')
    else if (packageInfo?.isDirectory()) {
      const pending = [{ absolute: packageRoot, relativePath: '.ai-engineering', depth: 0 }]
      while (pending.length) {
        const current = pending.pop(), entries = await readdir(current.absolute, { withFileTypes: true }); visitedEntries += entries.length
        if (visitedEntries > maxEntries) throw new ProjectConstraintAuditError('AUDIT_ENTRY_LIMIT', `Constraint audit exceeds ${maxEntries} directory entries`)
        for (const entry of entries) {
          const relativePath = `${current.relativePath}/${entry.name}`
          if (entry.isDirectory() && !entry.isSymbolicLink()) {
            if (current.depth >= maxDepth) throw new ProjectConstraintAuditError('AUDIT_DEPTH_LIMIT', `Constraint audit exceeds depth ${maxDepth}`)
            pending.push({ absolute: join(current.absolute, entry.name), relativePath, depth: current.depth + 1 }); continue
          }
          if (!files.has(relativePath)) await addTarget(relativePath, 'legacy-unknown', 'constraint-package-extra')
        }
      }
    }

    const pending = [{ absolute: root, relativePath: '', depth: 0 }]
    while (pending.length) {
      const current = pending.pop(), entries = current.relativePath ? await readdir(current.absolute, { withFileTypes: true }) : rootEntries
      if (current.relativePath) { visitedEntries += entries.length; if (visitedEntries > maxEntries) throw new ProjectConstraintAuditError('AUDIT_ENTRY_LIMIT', `Constraint audit exceeds ${maxEntries} directory entries`) }
      for (const entry of entries) {
        const relativePath = current.relativePath ? `${current.relativePath}/${entry.name}` : entry.name
        if (entry.isDirectory() && !entry.isSymbolicLink() && !SKIP_DIRECTORIES.has(entry.name) && relativePath !== '.ai-engineering') {
          if (current.depth >= maxDepth) throw new ProjectConstraintAuditError('AUDIT_DEPTH_LIMIT', `Constraint audit exceeds depth ${maxDepth}`)
          pending.push({ absolute: join(current.absolute, entry.name), relativePath, depth: current.depth + 1 })
        }
        else if (entry.isFile() && entry.name.toLocaleLowerCase('en-US') === 'agents.md' && relativePath !== 'AGENTS.md') await addTarget(toPosix(relativePath), 'project-owned', 'nested-ai-entry')
      }
    }

    const items = [...targets.values()].sort((left, right) => left.path.localeCompare(right.path)), blocking = items.filter(item => BLOCKING_STATUSES.has(item.governanceStatus))
    const timestamp = now(), createdAt = new Date(timestamp).toISOString(), auditId = randomUUID()
    const result = {
      schema: 'embedkit.constraint-project-audit', schemaVersion: 1, auditId, rootIdentity: sha256(`${canonicalRoot}\0${rootInfo.dev}\0${rootInfo.ino}`), packageDigest, createdAt,
      expiresAt: new Date(timestamp + auditTtlMs).toISOString(), tool: { name: 'embedkit-local-agent', version: toolVersion }, status: blocking.length ? 'blocked' : 'ready', canPlan: blocking.length === 0,
      parentScope: { status: 'not-authorized', issueCodes: ['parent-scope-not-read'] },
      metadataCoverage: { gitTracking: 'not-collected', permissions: 'not-collected', hardLinks: 'not-collected', reparsePoints: process.platform === 'win32' ? 'partial' : 'not-applicable' },
      limits: { maxTargets, maxEntries, maxDepth, maxFileBytes, maxTotalBytes },
      summary: { targets: items.length, missing: items.filter(item => item.governanceStatus === 'missing').length, current: items.filter(item => item.governanceStatus === 'current').length, customized: items.filter(item => item.governanceStatus === 'project-customized').length, blocking: blocking.length, bytesRead: totalBytes },
      items,
    }
    reserveAuditSlot(); audits.set(auditId, { result, selectionId, root: canonicalRoot }); return result
  }

  function get(auditId) {
    if (typeof auditId !== 'string' || !/^[0-9a-f-]{36}$/i.test(auditId)) throw new ProjectConstraintAuditError('INVALID_AUDIT_ID', 'Audit ID is invalid')
    pruneExpired(); const record = audits.get(auditId)
    if (!record) throw new ProjectConstraintAuditError('AUDIT_NOT_FOUND', 'Constraint audit is missing or expired', 404)
    return record.result
  }

  function resolveContext(auditId) {
    get(auditId)
    return audits.get(auditId)
  }

  return { audit, get, resolveContext }
}
