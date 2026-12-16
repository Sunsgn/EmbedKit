import { randomUUID } from 'node:crypto'
import { lstat, mkdir, opendir, readdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, resolve } from 'node:path'

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const folded = value => value.normalize('NFKC').toLocaleLowerCase('en-US')

export function normalizeDirectoryName(value) {
  if (typeof value !== 'string') throw new Error('Directory name must be a string')
  const name = value.normalize('NFC').trim()
  if (!name || name.length > 80) throw new Error('Directory name must contain 1 to 80 characters')
  if (name === '.' || name === '..' || /[\0-\x1f<>:"/\\|?*]/.test(name) || /[. ]$/.test(name)) throw new Error('Directory name contains unsupported path characters')
  if (WINDOWS_RESERVED_NAME.test(name)) throw new Error('Directory name is reserved by the operating system')
  return name
}

export function createDirectoryBrowserService({ getRoots, createSelection, resolveInitialBinding, now = Date.now, ttlMs = 5 * 60 * 1000, maxSessions = 8, maxNodes = 2048, maxEntries = 256 } = {}) {
  if (typeof getRoots !== 'function' || typeof createSelection !== 'function') throw new Error('Directory browser requires root discovery and selection authorization')
  const sessions = new Map(), nodes = new Map(), activeParents = new Set()
  const removeSession = sessionId => { sessions.delete(sessionId); for (const [nodeId, node] of nodes) if (node.sessionId === sessionId) nodes.delete(nodeId) }
  const prune = () => { const timestamp = now(); for (const [sessionId, session] of sessions) if (session.expiresAt <= timestamp) removeSession(sessionId) }
  const publicNode = node => ({ nodeId: node.nodeId, name: node.name, displayPath: node.path, parentNodeId: node.parentNodeId })
  const getNode = nodeId => {
    prune(); const node = nodes.get(nodeId), session = node && sessions.get(node.sessionId)
    if (!node || !session) throw new Error('Directory browser node is missing or expired')
    session.expiresAt = now() + ttlMs
    return node
  }
  const addNode = (sessionId, path, name, parentNodeId = null) => {
    for (const node of nodes.values()) if (node.sessionId === sessionId && node.path === path) return node
    if (nodes.size >= maxNodes) throw new Error('Directory browser node limit reached; close another browser session')
    const node = { nodeId: randomUUID(), sessionId, path, name, parentNodeId }; nodes.set(node.nodeId, node); return node
  }

  return {
    async start(bindingId) {
      prune(); if (sessions.size >= maxSessions) throw new Error('Too many directory browser sessions are open')
      const sessionId = randomUUID(), expiresAt = now() + ttlMs, roots = [], seen = new Set(); sessions.set(sessionId, { expiresAt })
      try {
        for (const candidate of await getRoots()) {
          if (typeof candidate?.path !== 'string' || !isAbsolute(candidate.path)) continue
          const path = resolve(candidate.path); if (seen.has(path.toLocaleLowerCase('en-US'))) continue
          const info = await lstat(path).catch(() => null)
          if (!info?.isDirectory() || info.isSymbolicLink()) continue
          seen.add(path.toLocaleLowerCase('en-US')); roots.push(publicNode(addNode(sessionId, path, candidate.name || path)))
        }
        if (!roots.length) throw new Error('No readable local directory roots are available')
        let initialNode = null
        if (bindingId) {
          if (typeof resolveInitialBinding !== 'function') throw new Error('Project binding lookup is unavailable')
          const binding = await resolveInitialBinding(bindingId)
          initialNode = publicNode(addNode(sessionId, binding.path, basename(binding.path)))
        }
        return { schemaVersion: 1, sessionId, expiresAt: new Date(expiresAt).toISOString(), roots, initialNode }
      } catch (error) { removeSession(sessionId); throw error }
    },
    async list(nodeId) {
      const node = getNode(nodeId), info = await lstat(node.path)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Directory browser target is no longer a direct directory')
      const directories = [], files = [], directory = await opendir(node.path), seen = new Set(); let truncated = false
      try {
        for await (const entry of directory) {
          if (entry.isSymbolicLink() || seen.has(entry.name.toLocaleLowerCase('en-US'))) continue
          if (directories.length >= maxEntries) { truncated = true; break }
          seen.add(entry.name.toLocaleLowerCase('en-US')); const child = resolve(node.path, entry.name)
          if (entry.isDirectory()) directories.push(publicNode(addNode(node.sessionId, child, entry.name, node.nodeId)))
          else if (entry.isFile()) files.push({ ...publicNode(addNode(node.sessionId, child, entry.name, node.nodeId)), kind: 'file' })
        }
      } finally { await directory.close().catch(() => undefined) }
      directories.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }))
      return { schemaVersion: 1, current: publicNode(node), directories, files, truncated, maxEntries }
    },
    async create(nodeId, inputName) {
      const node = getNode(nodeId), name = normalizeDirectoryName(inputName), parentInfo = await lstat(node.path)
      if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) throw new Error('Directory browser target is no longer a direct directory')
      const parentKey = folded(node.path)
      if (activeParents.has(parentKey)) throw new Error('Another directory is being created in this location')
      activeParents.add(parentKey)
      try {
        const siblings = await readdir(node.path)
        if (siblings.some(item => folded(item) === folded(name))) throw new Error('A directory or file with the same portable name already exists')
        const targetPath = resolve(node.path, name)
        if (dirname(targetPath) !== node.path || basename(targetPath) !== name) throw new Error('Directory escaped the selected parent')
        await mkdir(targetPath, { recursive: false })
        const targetInfo = await lstat(targetPath)
        if (!targetInfo.isDirectory() || targetInfo.isSymbolicLink()) throw new Error('Created target is not a direct directory')
        return publicNode(addNode(node.sessionId, targetPath, name, node.nodeId))
      } finally { activeParents.delete(parentKey) }
    },
    async select(nodeId) {
      const node = getNode(nodeId), info = await lstat(node.path)
      if (info.isFile()) return { ...createSelection('file', node.path, info), displayPath: node.path }
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Selected path is no longer a direct directory or file')
      return { ...createSelection('directory', node.path, info), displayPath: node.path }
    },
    close(sessionId) { prune(); const existed = sessions.has(sessionId); removeSession(sessionId); return { closed: existed } },
  }
}
