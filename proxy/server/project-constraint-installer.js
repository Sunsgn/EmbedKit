import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { PROJECT_CONSTRAINT_ENTRY_FILES, mergeConstraintEntry } from './project-constraint-entry.js'
import { buildMergedConstraintDocument, collectMergedConstraintSources, MERGED_CONSTRAINT_PATH } from './project-constraint-merged.js'
import { collectConstraintPackage, sha256 } from './project-constraint-package.js'

async function pathInfo(path) { try { return await lstat(path) } catch (error) { if (error?.code === 'ENOENT') return null; throw error } }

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
    async install({ selectionId, entryOnly = false } = {}) {
      if (typeof entryOnly !== 'boolean') throw new Error('Constraint entryOnly mode must be boolean')
      prune(); if (operations.size >= maxOperations) throw new Error('Too many constraint installations are awaiting rollback expiry')
      const selection = getSelection(selectionId, 'directory'), root = resolve(selection.path), rootInfo = await lstat(root)
      if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('Selected project root is not a direct directory')
      const { files, packageDigest } = await collectConstraintPackage(resolve(sourceRoot), limits), plans = []
      let consideredFiles = 0
      if (entryOnly) {
        const sources = await collectMergedConstraintSources(root, { maxFileBytes, maxTotalBytes, managedSourceFiles: files })
        const relativePath = MERGED_CONSTRAINT_PATH, target = join(root, ...relativePath.split('/')), info = await pathInfo(target)
        const content = Buffer.from(buildMergedConstraintDocument(sources), 'utf8')
        consideredFiles = 1
        if (!info) plans.push({ relativePath, target, original: null, content })
        else {
          if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Constraint target is not a direct file: ${relativePath}`)
          const original = await readFile(target)
          if (sha256(content) !== sha256(original)) plans.push({ relativePath, target, original, content })
        }
      }
      for (const [relativePath, source] of files) {
        if (relativePath === 'README.md') continue
        if (!relativePath.startsWith('.ai-engineering/') && !PROJECT_CONSTRAINT_ENTRY_FILES.has(relativePath)) continue
        if (entryOnly) continue
        consideredFiles += 1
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
        const content = mergeConstraintEntry(original, source)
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
      return { schemaVersion: 1, operationId, packageDigest, installedAt, mode: entryOnly ? 'entry-only' : 'full-package', createdFiles: applied.filter(item => item.original === null).length, updatedEntries: applied.filter(item => item.original !== null).length, unchangedFiles: consideredFiles - applied.length }
    },
    async rollback(operationId) {
      prune(); const operation = operations.get(operationId)
      if (!operation) throw new Error('Constraint installation operation is missing or expired')
      await restore(operation.changes, operation.directories, true); operations.delete(operationId)
      return { rolledBack: true }
    },
  }
}
