import { randomUUID } from 'node:crypto'
import { lstat, opendir } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'

export function createDirectoryBrowserService({ getRoots, createSelection, now = Date.now, ttlMs = 5 * 60 * 1000, maxSessions = 8, maxNodes = 2048, maxEntries = 256 } = {}) {
  if (typeof getRoots !== 'function' || typeof createSelection !== 'function') throw new Error('Directory browser requires root discovery and selection authorization')
  const sessions = new Map(), nodes = new Map()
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
    async start() {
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
        return { schemaVersion: 1, sessionId, expiresAt: new Date(expiresAt).toISOString(), roots }
      } catch (error) { removeSession(sessionId); throw error }
    },
    async list(nodeId) {
      const node = getNode(nodeId), info = await lstat(node.path)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Directory browser target is no longer a direct directory')
      const directories = [], directory = await opendir(node.path), seen = new Set(); let truncated = false
      try {
        for await (const entry of directory) {
          if (!entry.isDirectory() || entry.isSymbolicLink() || seen.has(entry.name.toLocaleLowerCase('en-US'))) continue
          if (directories.length >= maxEntries) { truncated = true; break }
          seen.add(entry.name.toLocaleLowerCase('en-US')); directories.push(publicNode(addNode(node.sessionId, resolve(node.path, entry.name), entry.name, node.nodeId)))
        }
      } finally { await directory.close().catch(() => undefined) }
      directories.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }))
      return { schemaVersion: 1, current: publicNode(node), directories, truncated, maxEntries }
    },
    async select(nodeId) {
      const node = getNode(nodeId), info = await lstat(node.path)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Selected directory is no longer a direct directory')
      return { ...createSelection('directory', node.path, info), displayPath: node.path }
    },
    close(sessionId) { prune(); const existed = sessions.has(sessionId); removeSession(sessionId); return { closed: existed } },
  }
}
