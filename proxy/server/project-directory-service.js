import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, realpath, rmdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

export function normalizeProjectDirectoryName(value) {
  if (typeof value !== 'string') throw new Error('Project name must be a string')
  const name = value.normalize('NFC').trim()
  if (!name || name.length > 80) throw new Error('Project name must contain 1 to 80 characters')
  if (name === '.' || name === '..' || /[\0-\x1f<>:"/\\|?*]/.test(name) || /[. ]$/.test(name)) throw new Error('Project name contains unsupported path characters')
  if (WINDOWS_RESERVED_NAME.test(name)) throw new Error('Project name is reserved by the operating system')
  return name
}

const folded = value => value.normalize('NFKC').toLocaleLowerCase('en-US')

export function createProjectDirectoryService({ getSelection, createSelection, now = Date.now, operationTtlMs = 15 * 60 * 1000, maxOperations = 64 } = {}) {
  if (typeof getSelection !== 'function') throw new Error('Project directory service requires authorized directory selections')
  const operations = new Map()
  const activeParents = new Set()

  const prune = () => { const timestamp = now(); for (const [id, operation] of operations) if (operation.expiresAt <= timestamp) operations.delete(id) }

  return {
    async create({ parentSelectionId, name: inputName } = {}) {
      prune()
      if (operations.size >= maxOperations) throw new Error('Too many project creation operations are awaiting rollback expiry')
      const selection = getSelection(parentSelectionId, 'directory')
      const name = normalizeProjectDirectoryName(inputName)
      const parentPath = resolve(selection.path)
      const parentInfo = await lstat(parentPath)
      if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) throw new Error('Selected parent is not a direct directory')
      const canonicalParent = await realpath(parentPath)
      const parentKey = folded(canonicalParent)
      if (activeParents.has(parentKey)) throw new Error('Another project directory is being created in this parent')
      activeParents.add(parentKey)
      try {
        const siblings = await readdir(parentPath)
        if (siblings.some(item => folded(item) === folded(name))) throw new Error('A directory or file with the same portable name already exists')
        const targetPath = join(parentPath, name)
        if (dirname(targetPath) !== parentPath || basename(targetPath) !== name) throw new Error('Project directory escaped the selected parent')
        await mkdir(targetPath, { recursive: false })
        const targetInfo = await lstat(targetPath)
        if (!targetInfo.isDirectory() || targetInfo.isSymbolicLink()) throw new Error('Created target is not a direct directory')
        const targetSelection = typeof createSelection === 'function' ? createSelection('directory', targetPath, targetInfo) : null
        const operationId = randomUUID(), createdAt = new Date(now()).toISOString()
        operations.set(operationId, { path: targetPath, device: targetInfo.dev, inode: targetInfo.ino, expiresAt: now() + operationTtlMs })
        return { schemaVersion: 1, operationId, selectionId: targetSelection?.selectionId, expiresAt: targetSelection?.expiresAt, name, path: targetPath, createdAt }
      } finally { activeParents.delete(parentKey) }
    },
    async rollback(operationId) {
      prune()
      const operation = operations.get(operationId)
      if (!operation) throw new Error('Project creation operation is missing or expired')
      const info = await lstat(operation.path)
      if (!info.isDirectory() || info.isSymbolicLink() || info.dev !== operation.device || info.ino !== operation.inode) throw new Error('Created directory identity changed; rollback stopped')
      if ((await readdir(operation.path)).length) throw new Error('Created directory is no longer empty; rollback stopped')
      await rmdir(operation.path)
      operations.delete(operationId)
      return { rolledBack: true }
    },
  }
}
