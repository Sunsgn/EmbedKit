export const DEFAULT_CONSTRAINT_ADAPTERS = Object.freeze([
  Object.freeze({
    id: 'codex-project-instructions', schemaVersion: 1, adapterVersion: 1, client: 'codex-cli',
    displayName: 'Codex project instructions', kind: 'root-entry', targetPaths: Object.freeze(['AGENTS.md']),
    discovery: Object.freeze({ mechanism: 'project-instruction-file', scope: 'project-root' }),
    verification: Object.freeze({ status: 'not-run', boundary: 'Adapter structure is tested; real client discovery must be accepted separately.' }),
  }),
])

const publicAdapter = adapter => ({
  id: adapter.id, schemaVersion: adapter.schemaVersion, adapterVersion: adapter.adapterVersion, client: adapter.client,
  displayName: adapter.displayName, kind: adapter.kind, targetPaths: [...adapter.targetPaths],
  discovery: { ...adapter.discovery }, verification: { ...adapter.verification },
})

export function createProjectConstraintAdapterRegistry(adapters = DEFAULT_CONSTRAINT_ADAPTERS) {
  const byId = new Map()
  for (const adapter of adapters) {
    if (!adapter || typeof adapter.id !== 'string' || !/^[a-z0-9][a-z0-9-]{2,63}$/.test(adapter.id)) throw new Error('Constraint adapter ID is invalid')
    if (byId.has(adapter.id)) throw new Error(`Duplicate constraint adapter: ${adapter.id}`)
    if (adapter.schemaVersion !== 1 || !Number.isSafeInteger(adapter.adapterVersion) || adapter.adapterVersion < 1) throw new Error(`Constraint adapter version is invalid: ${adapter.id}`)
    if (adapter.kind !== 'root-entry' || !Array.isArray(adapter.targetPaths) || !adapter.targetPaths.length) throw new Error(`Constraint adapter targets are invalid: ${adapter.id}`)
    if (adapter.targetPaths.some(path => typeof path !== 'string' || path.includes('..') || path.startsWith('/') || path.includes('\\'))) throw new Error(`Constraint adapter target path is invalid: ${adapter.id}`)
    byId.set(adapter.id, Object.freeze({ ...adapter, targetPaths: Object.freeze([...adapter.targetPaths]) }))
  }
  return Object.freeze({
    list: () => ({ schema: 'embedkit.constraint-adapter-catalog', schemaVersion: 1, adapters: [...byId.values()].map(publicAdapter) }),
    resolve(ids) {
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > byId.size) throw new Error('At least one supported constraint adapter is required')
      if (new Set(ids).size !== ids.length) throw new Error('Constraint adapter IDs must be unique')
      return ids.map(id => {
        if (typeof id !== 'string' || !byId.has(id)) throw new Error(`Unsupported constraint adapter: ${String(id)}`)
        return byId.get(id)
      })
    },
  })
}
