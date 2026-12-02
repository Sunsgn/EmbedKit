import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { TextDecoder } from 'node:util'

const MANIFEST = '.ai-engineering/installation/PACKAGE_MANIFEST.md'
const ENTRY_FILES = new Set(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'AI-INSTRUCTIONS.md', '.github/copilot-instructions.md'])
const BEGIN = '<!-- EMBEDKIT-AI-CONSTRAINTS:BEGIN schema=1 -->'
const END = '<!-- EMBEDKIT-AI-CONSTRAINTS:END -->'
const ROUTE = `${BEGIN}\n## EmbedKit AI 嵌入式工程约束\n\n开始或继续开发前，读取 \`.ai-engineering/rules/00_规范效力与加载规则.md\`，再按 \`.ai-engineering/RULES_INDEX.md\` 加载当前任务所需规则。保留并同时遵守本文件原有项目规则；约束加载不代表测试、硬件验证或发布已经通过。\n${END}`
const sha256 = value => createHash('sha256').update(value).digest('hex')

async function pathInfo(path) { try { return await lstat(path) } catch (error) { if (error?.code === 'ENOENT') return null; throw error } }

async function collectSource(root, limits) {
  const files = new Map(), pending = ['']; let bytes = 0
  while (pending.length) {
    const current = pending.pop(), absolute = join(root, current)
    for (const item of await readdir(absolute, { withFileTypes: true })) {
      const path = current ? `${current}/${item.name}` : item.name
      if (item.isSymbolicLink()) throw new Error(`Constraint package contains a symbolic link: ${path}`)
      if (item.isDirectory()) { pending.push(path); continue }
      if (!item.isFile()) throw new Error(`Constraint package contains an unsupported entry: ${path}`)
      const content = await readFile(join(root, ...path.split('/')))
      if (content.length > limits.maxFileBytes) throw new Error(`Constraint package file exceeds the limit: ${path}`)
      bytes += content.length
      if (files.size + 1 > limits.maxFiles || bytes > limits.maxTotalBytes) throw new Error('Constraint package exceeds the file or byte limit')
      files.set(path, content)
    }
  }
  const manifest = files.get(MANIFEST)
  if (!manifest) throw new Error('Constraint package integrity manifest is missing')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(manifest), declared = new Map()
  for (const match of text.matchAll(/^\| `([^`]+)` \| `([a-f0-9]{64})` \|$/gmu)) declared.set(match[1], match[2])
  const actualPaths = [...files.keys()].filter(path => path !== MANIFEST).sort()
  if (declared.size !== actualPaths.length || actualPaths.some(path => !declared.has(path))) throw new Error('Constraint package manifest does not match the file set')
  for (const path of actualPaths) if (sha256(files.get(path)) !== declared.get(path)) throw new Error(`Constraint package hash mismatch: ${path}`)
  return { files, packageDigest: sha256(actualPaths.map(path => `${path}\0${declared.get(path)}`).join('\n')) }
}

function mergeEntry(existing, source) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(existing)
  const beginCount = text.split(BEGIN).length - 1, endCount = text.split(END).length - 1
  if (beginCount || endCount) {
    if (beginCount !== 1 || endCount !== 1 || text.indexOf(BEGIN) > text.indexOf(END)) throw new Error('Existing AI entry contains an incomplete or duplicate EmbedKit managed block')
    const managed = text.slice(text.indexOf(BEGIN), text.indexOf(END) + END.length).replaceAll('\r\n', '\n')
    if (managed !== ROUTE) throw new Error('Existing EmbedKit managed block differs from the supported version')
    return existing
  }
  if (sha256(existing) === sha256(source)) return existing
  const newline = text.includes('\r\n') ? '\r\n' : '\n', prefix = text && !text.endsWith('\n') ? `${newline}${newline}` : text ? newline : ''
  return Buffer.from(`${text}${prefix}${ROUTE.replaceAll('\n', newline)}${newline}`, 'utf8')
}

async function ensureParentDirectories(root, target, createdDirectories) {
  const targetParent = dirname(target), rel = relative(root, targetParent)
  if (rel.startsWith('..') || rel.split(sep).includes('..')) throw new Error('Constraint target escaped the authorized project root')
  let current = root
  for (const segment of rel.split(sep).filter(Boolean)) {
    current = join(current, segment)
    const info = await pathInfo(current)
    if (info) { if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Constraint parent is not a direct directory: ${relative(root, current)}`); continue }
    await mkdir(current); createdDirectories.push(current)
  }
}

export function createProjectConstraintInstaller({ sourceRoot, getSelection, now = Date.now, operationTtlMs = 15 * 60 * 1000, maxOperations = 32, maxFiles = 128, maxFileBytes = 256 * 1024, maxTotalBytes = 4 * 1024 * 1024 } = {}) {
  if (!sourceRoot || typeof getSelection !== 'function') throw new Error('Constraint installer requires a package source and authorized directory selections')
  const operations = new Map(), limits = { maxFiles, maxFileBytes, maxTotalBytes }
  const prune = () => { const timestamp = now(); for (const [id, item] of operations) if (item.expiresAt <= timestamp) operations.delete(id) }

  async function restore(changes, directories, verifyInstalled) {
    if (verifyInstalled) for (const change of changes) {
      const current = await pathInfo(change.target)
      if (!current?.isFile() || current.isSymbolicLink() || sha256(await readFile(change.target)) !== change.installedSha256) throw new Error(`Installed constraint file changed; rollback stopped: ${change.relativePath}`)
    }
    for (const change of [...changes].reverse()) {
      if (change.original === null) await unlink(change.target)
      else { const temporary = `${change.target}.embedkit-rollback-${randomUUID()}`; await writeFile(temporary, change.original, { flag: 'wx' }); await rename(temporary, change.target) }
    }
    for (const directory of [...directories].reverse()) { try { await rmdir(directory) } catch (error) { if (!['ENOTEMPTY', 'ENOENT'].includes(error?.code)) throw error } }
  }

  return {
    async install({ selectionId } = {}) {
      prune(); if (operations.size >= maxOperations) throw new Error('Too many constraint installations are awaiting rollback expiry')
      const selection = getSelection(selectionId, 'directory'), root = resolve(selection.path), rootInfo = await lstat(root)
      if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('Selected project root is not a direct directory')
      const { files, packageDigest } = await collectSource(resolve(sourceRoot), limits), plans = []
      for (const [relativePath, source] of files) {
        if (relativePath === 'README.md') continue
        if (!relativePath.startsWith('.ai-engineering/') && !ENTRY_FILES.has(relativePath)) continue
        const target = join(root, ...relativePath.split('/')), targetRelative = relative(root, target)
        if (targetRelative.startsWith('..') || resolve(root, targetRelative) !== target) throw new Error(`Unsafe constraint target: ${relativePath}`)
        const info = await pathInfo(target)
        if (!info) { plans.push({ relativePath, target, original: null, content: source }); continue }
        if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Constraint target is not a direct file: ${relativePath}`)
        const original = await readFile(target)
        if (relativePath.startsWith('.ai-engineering/')) {
          if (sha256(original) !== sha256(source)) throw new Error(`Constraint package conflict: ${relativePath}`)
          continue
        }
        const content = mergeEntry(original, source)
        if (sha256(content) !== sha256(original)) plans.push({ relativePath, target, original, content })
      }
      const createdDirectories = [], applied = []
      try {
        for (const plan of plans) {
          await ensureParentDirectories(root, plan.target, createdDirectories)
          const current = await pathInfo(plan.target)
          if (plan.original === null ? current !== null : !current?.isFile() || current.isSymbolicLink() || sha256(await readFile(plan.target)) !== sha256(plan.original)) throw new Error(`Constraint target changed during installation: ${plan.relativePath}`)
          if (plan.original === null) await writeFile(plan.target, plan.content, { flag: 'wx' })
          else { const temporary = `${plan.target}.embedkit-install-${randomUUID()}`; await writeFile(temporary, plan.content, { flag: 'wx' }); await rename(temporary, plan.target) }
          applied.push({ ...plan, installedSha256: sha256(plan.content) })
        }
      } catch (error) { await restore(applied, createdDirectories, false); throw error }
      const operationId = randomUUID(), installedAt = new Date(now()).toISOString()
      operations.set(operationId, { changes: applied, directories: createdDirectories, expiresAt: now() + operationTtlMs })
      return { schemaVersion: 1, operationId, packageDigest, installedAt, createdFiles: applied.filter(item => item.original === null).length, updatedEntries: applied.filter(item => item.original !== null).length, unchangedFiles: files.size - 1 - applied.length }
    },
    async rollback(operationId) {
      prune(); const operation = operations.get(operationId)
      if (!operation) throw new Error('Constraint installation operation is missing or expired')
      await restore(operation.changes, operation.directories, true); operations.delete(operationId)
      return { rolledBack: true }
    },
  }
}
