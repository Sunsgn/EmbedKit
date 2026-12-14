import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { PROJECT_CONSTRAINT_ENTRY_FILES, mergeConstraintEntry } from './project-constraint-entry.js'
import { buildMergedConstraintDocument, collectMergedConstraintSources, MERGED_CONSTRAINT_PATH } from './project-constraint-merged.js'
import { collectConstraintPackage, sha256 } from './project-constraint-package.js'

export const CONSTRAINT_INSTALL_MODES = Object.freeze(['general', 'embedded'])
const GENERAL_AGENTS = '# EmbedKit 通用工程约束入口\n\n开始或继续任务前，读取 `.ai-engineering/rules/00_规范效力与加载规则.md`，再按 `.ai-engineering/RULES_INDEX.md` 加载当前任务所需的通用规则。通用约束不代表构建、测试、硬件验证或发布已经通过。\n'
const GENERAL_INDEX = '# 通用规则索引与任务路由\n\n本文件只定位跨项目通用规则，不包含芯片、RTOS、IDE、工具链或嵌入式专业规则。任务涉及具体平台或专业领域时，必须先取得项目事实和相应专业资料，不得由本索引猜测。\n\n| 任务 | 必须加载 |\n|---|---|\n| 软件、硬件、测试或工具变更 | `rules/00_规范效力与加载规则.md` 至当前适用的通用规则 |\n| 目录、状态、版本和交付 | `rules/04_Git与变更管理.md`、`rules/05_数据版本与兼容性.md` |\n\n未安装嵌入式专用约束时，不得把本文件解释为芯片、RTOS、IDE、工具链或硬件结论。\n'

function selectFiles(files, mode) {
  if (mode === 'embedded') return files
  const selected = new Map()
  for (const [path, content] of files) {
    if (path === 'AGENTS.md') selected.set(path, Buffer.from(GENERAL_AGENTS, 'utf8'))
    else if (path === '.ai-engineering/RULES_INDEX.md') selected.set(path, Buffer.from(GENERAL_INDEX, 'utf8'))
    else if (path === '.ai-engineering/VERSION.md' || path.startsWith('.ai-engineering/rules/') || path.startsWith('.ai-engineering/templates/') || path.startsWith('.ai-engineering/installation/')) {
      if (!path.endsWith('/PACKAGE_MANIFEST.md') && !path.endsWith('/MANIFEST.md')) selected.set(path, content)
    } else if (path.startsWith('.ai-engineering/project-framework/')) selected.set(path, content)
  }
  return selected
}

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
    async install({ selectionId, entryOnly = false, mode = 'embedded' } = {}) {
      if (typeof entryOnly !== 'boolean') throw new Error('Constraint entryOnly mode must be boolean')
      if (!CONSTRAINT_INSTALL_MODES.includes(mode)) throw new Error(`Unsupported constraint installation mode: ${mode}`)
      prune(); if (operations.size >= maxOperations) throw new Error('Too many constraint installations are awaiting rollback expiry')
      const selection = getSelection(selectionId, 'directory'), root = resolve(selection.path), rootInfo = await lstat(root)
      if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('Selected project root is not a direct directory')
      const collected = await collectConstraintPackage(resolve(sourceRoot), limits), files = selectFiles(collected.files, mode), packageDigest = sha256([...files].map(([path, content]) => `${path}\0${sha256(content)}`).join('\n')), plans = []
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
      return { schemaVersion: 1, operationId, packageDigest, installedAt, mode: entryOnly ? 'entry-only' : mode, createdFiles: applied.filter(item => item.original === null).length, updatedEntries: applied.filter(item => item.original !== null).length, unchangedFiles: consideredFiles - applied.length }
    },
    async rollback(operationId) {
      prune(); const operation = operations.get(operationId)
      if (!operation) throw new Error('Constraint installation operation is missing or expired')
      await restore(operation.changes, operation.directories, true); operations.delete(operationId)
      return { rolledBack: true }
    },
  }
}
