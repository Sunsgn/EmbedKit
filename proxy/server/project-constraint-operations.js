import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { sha256 } from './project-constraint-package.js'

const RECORD_SCHEMA = 'embedkit.constraint-operation'
const RECORD_VERSION = 1
const APPROVAL_SCHEMA = 'embedkit.constraint-approval'
const TERMINAL_STATES = new Set(['completed', 'rolled-back', 'failed'])

export class ProjectConstraintOperationError extends Error {
  constructor(code, message, status = 400) { super(message); this.name = 'ProjectConstraintOperationError'; this.code = code; this.status = status }
}

async function pathInfo(path) { try { return await lstat(path) } catch (error) { if (error?.code === 'ENOENT') return null; throw error } }
const safeId = value => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value)
const safeKey = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{8,128}$/.test(value)
const safeRelative = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && !value.includes('\\') && !value.includes('\0') && value.split('/').every(part => part && part !== '.' && part !== '..')
const validRecord = record => record?.schema === RECORD_SCHEMA && record.schemaVersion === RECORD_VERSION && safeId(record.operationId)
  && safeId(record.planId) && /^[a-f0-9]{64}$/.test(record.planDigest) && safeKey(record.idempotencyKey)
  && typeof record.root === 'string' && isAbsolute(record.root) && /^[a-f0-9]{64}$/.test(record.rootIdentity)
  && Number.isSafeInteger(record.appliedCount) && record.appliedCount >= 0 && Array.isArray(record.actions) && record.appliedCount <= record.actions.length && record.actions.length <= 128
  && record.actions.every(action => action && /^[A-Za-z0-9._-]{1,80}$/.test(action.actionId) && safeRelative(action.path) && typeof action.before?.exists === 'boolean' && (!action.before.exists || /^[a-f0-9]{64}$/.test(action.before.sha256)) && /^[a-f0-9]{64}$/.test(action.after?.sha256))
  && Array.isArray(record.createdDirectories) && record.createdDirectories.every(safeRelative)
const publicOperation = record => ({
  schema: record.schema, schemaVersion: record.schemaVersion, operationId: record.operationId, planId: record.planId,
  planDigest: record.planDigest, rootIdentity: record.rootIdentity, idempotencyKey: record.idempotencyKey,
  state: record.state, result: record.result, stage: record.stage, createdAt: record.createdAt, updatedAt: record.updatedAt,
  completedAt: record.completedAt, rolledBackAt: record.rolledBackAt,
  summary: { actions: record.actions.length, applied: record.appliedCount, creates: record.actions.filter(item => !item.before.exists).length, updates: record.actions.filter(item => item.before.exists).length },
  error: record.error || undefined,
})

async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  try { await writeFile(temporary, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' }); await rename(temporary, path) }
  finally { await rm(temporary, { force: true }).catch(() => undefined) }
}

async function ensureDirectParents(root, relativePath, created) {
  const parent = dirname(join(root, ...relativePath.split('/'))), rel = relative(root, parent)
  if (rel.startsWith('..') || rel.split(sep).includes('..')) throw new ProjectConstraintOperationError('UNSAFE_OPERATION_TARGET', `Constraint target escaped the project root: ${relativePath}`, 409)
  let current = root, currentRelative = ''
  for (const segment of rel.split(sep).filter(Boolean)) {
    current = join(current, segment); currentRelative = currentRelative ? `${currentRelative}/${segment}` : segment
    const info = await pathInfo(current)
    if (info) { if (!info.isDirectory() || info.isSymbolicLink()) throw new ProjectConstraintOperationError('UNSAFE_OPERATION_TARGET', `Constraint parent is indirect: ${currentRelative}`, 409); continue }
    await mkdir(current); created.push(currentRelative)
  }
}

function encrypt(key, content) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv), ciphertext = Buffer.concat([cipher.update(content), cipher.final()])
  return { schemaVersion: 1, algorithm: 'aes-256-gcm', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') }
}

function decrypt(key, payload) {
  if (payload?.schemaVersion !== 1 || payload.algorithm !== 'aes-256-gcm') throw new Error('Unsupported constraint backup format')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'base64')); decipher.setAuthTag(Buffer.from(payload.tag, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(payload.ciphertext, 'base64')), decipher.final()])
}

export function createProjectConstraintOperationService({ stateRoot, resolvePlanContext, now = Date.now, maxRecords = 80, maxApprovals = 64, maxConcurrent = 4, maxBackupBytes = 16 * 1024 * 1024, faultInjector = async () => {}, isProcessAlive = pid => { try { process.kill(pid, 0); return true } catch { return false } } } = {}) {
  if (!stateRoot || typeof resolvePlanContext !== 'function') throw new Error('Constraint operations require a state root and plan resolver')
  if (![maxRecords, maxApprovals, maxConcurrent, maxBackupBytes].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('Constraint operation limits must be positive safe integers')
  const records = new Map(), approvals = new Map(), activeRoots = new Set(), cancelled = new Set(), damagedRecords = new Set()
  const recordsRoot = join(stateRoot, 'records'), backupsRoot = join(stateRoot, 'backups'), locksRoot = join(stateRoot, 'locks'), keyFile = join(stateRoot, 'backup.key')
  let keyPromise, readyPromise

  const recordFile = id => join(recordsRoot, `${id}.json`)
  const backupFile = (operationId, actionId, kind) => join(backupsRoot, operationId, `${actionId}.${kind}.json`)
  const lockFile = rootIdentity => join(locksRoot, `${rootIdentity}.lock`)
  const timestamp = () => new Date(now()).toISOString()
  const persist = async record => { record.updatedAt = timestamp(); records.set(record.operationId, record); await atomicJson(recordFile(record.operationId), record) }

  const loadKey = () => {
    if (!keyPromise) keyPromise = (async () => {
      await mkdir(stateRoot, { recursive: true, mode: 0o700 })
      try {
        const existing = await readFile(keyFile)
        if (existing.length !== 32) throw new ProjectConstraintOperationError('BACKUP_KEY_INVALID', 'Constraint backup key is invalid; writes are blocked', 503)
        return existing
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
        const created = randomBytes(32)
        try { await writeFile(keyFile, created, { flag: 'wx', mode: 0o600 }) }
        catch (writeError) { if (writeError?.code !== 'EEXIST') throw writeError; const concurrent = await readFile(keyFile); if (concurrent.length !== 32) throw new ProjectConstraintOperationError('BACKUP_KEY_INVALID', 'Constraint backup key is invalid; writes are blocked', 503); return concurrent }
        return created
      }
    })()
    return keyPromise
  }

  const readProtected = async (record, action, kind, expectedSha256) => {
    const key = await loadKey(), payload = JSON.parse(await readFile(backupFile(record.operationId, action.actionId, kind), 'utf8')), content = decrypt(key, payload)
    if (sha256(content) !== expectedSha256) throw new ProjectConstraintOperationError('BACKUP_INTEGRITY_FAILED', `Constraint ${kind} backup integrity failed: ${action.path}`, 500)
    return content
  }
  const readBackup = (record, action) => action.before.exists ? readProtected(record, action, 'before', action.before.sha256) : Promise.resolve(null)
  const readDesired = (record, action) => readProtected(record, action, 'after', action.after.sha256)

  const writeProtected = async (record, action, kind, content) => {
    const key = await loadKey(), target = backupFile(record.operationId, action.actionId, kind)
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    await writeFile(target, JSON.stringify(encrypt(key, content)), { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  }

  async function acquire(record) {
    if (activeRoots.size >= maxConcurrent) throw new ProjectConstraintOperationError('CONSTRAINT_OPERATION_CAPACITY', `At most ${maxConcurrent} constraint operations may run concurrently`, 429)
    if (activeRoots.has(record.rootIdentity)) throw new ProjectConstraintOperationError('CONSTRAINT_OPERATION_BUSY', 'Another constraint operation is active for this project', 409)
    activeRoots.add(record.rootIdentity); await mkdir(locksRoot, { recursive: true, mode: 0o700 })
    try {
      const handle = await open(lockFile(record.rootIdentity), 'wx', 0o600)
      await handle.writeFile(JSON.stringify({ schemaVersion: 1, operationId: record.operationId, pid: process.pid, createdAt: timestamp() })); await handle.close()
    } catch (error) { activeRoots.delete(record.rootIdentity); if (error?.code === 'EEXIST') throw new ProjectConstraintOperationError('CONSTRAINT_OPERATION_LOCKED', 'Another Local Agent process owns this project constraint lock', 409); throw error }
  }
  async function release(record) { activeRoots.delete(record.rootIdentity); await rm(lockFile(record.rootIdentity), { force: true }).catch(() => undefined) }

  async function validateCurrent(record, count = record.actions.length) {
    const canonical = await realpath(record.root), rootInfo = await stat(canonical)
    if (canonical !== record.root || sha256(`${canonical}\0${rootInfo.dev}\0${rootInfo.ino}`) !== record.rootIdentity) throw new ProjectConstraintOperationError('PROJECT_ROOT_CHANGED', 'Project root identity changed after approval', 409)
    for (const action of record.actions.slice(0, count)) {
      const target = join(record.root, ...action.path.split('/')), info = await pathInfo(target)
      if (action.before.exists) {
        if (!info?.isFile() || info.isSymbolicLink() || sha256(await readFile(target)) !== action.before.sha256) throw new ProjectConstraintOperationError('PROJECT_CHANGED_AFTER_PLAN', `Project target changed after plan: ${action.path}`, 409)
      } else if (info) throw new ProjectConstraintOperationError('PROJECT_CHANGED_AFTER_PLAN', `Project target appeared after plan: ${action.path}`, 409)
    }
  }

  async function restore(record, { protectAfter = false } = {}) {
    if (record.pendingTemporary) { await rm(join(record.root, ...record.pendingTemporary.split('/')), { force: true }).catch(() => undefined); record.pendingTemporary = undefined; record.pendingActionId = undefined }
    if (protectAfter) for (const action of record.actions.slice(0, record.appliedCount)) {
      const target = join(record.root, ...action.path.split('/')), info = await pathInfo(target)
      if (!info?.isFile() || info.isSymbolicLink()) throw new ProjectConstraintOperationError('ROLLBACK_CONFLICT', `Installed target is missing or indirect: ${action.path}`, 409)
      const current = await readFile(target)
      if (sha256(current) === action.after.sha256) continue
      if (!action.before.exists || action.owner !== 'project-owned') throw new ProjectConstraintOperationError('ROLLBACK_CONFLICT', `Installed target changed after integration: ${action.path}`, 409)
      const original = await readBackup(record, action), installed = await readDesired(record, action), appended = installed.subarray(original.length), offset = current.indexOf(appended)
      if (!appended.length || offset < 0 || current.indexOf(appended, offset + 1) >= 0) throw new ProjectConstraintOperationError('ROLLBACK_CONFLICT', `Managed entry changed after integration: ${action.path}`, 409)
    }
    for (const action of [...record.actions.slice(0, record.appliedCount)].reverse()) {
      const target = join(record.root, ...action.path.split('/')), current = await readFile(target)
      if (!action.before.exists) await unlink(target)
      else {
        const original = await readBackup(record, action), installed = await readDesired(record, action)
        let restored = original
        if (protectAfter && sha256(current) !== action.after.sha256) {
          const appended = installed.subarray(original.length), offset = current.indexOf(appended)
          restored = Buffer.concat([current.subarray(0, offset), current.subarray(offset + appended.length)])
        }
        const temporary = `${target}.embedkit-rollback-${randomUUID()}`; await writeFile(temporary, restored, { flag: 'wx' }); await rename(temporary, target)
      }
    }
    for (const path of [...record.createdDirectories].reverse()) { try { await rmdir(join(record.root, ...path.split('/'))) } catch (error) { if (!['ENOENT', 'ENOTEMPTY'].includes(error?.code)) throw error } }
  }

  async function recoverRecord(record) {
    const lockPath = lockFile(record.rootIdentity)
    const canonical = await realpath(record.root), rootInfo = await stat(canonical)
    if (canonical !== record.root || sha256(`${canonical}\0${rootInfo.dev}\0${rootInfo.ino}`) !== record.rootIdentity) { record.state = 'recovery-required'; record.result = 'BLOCKED'; record.error = { code: 'PROJECT_ROOT_CHANGED', message: 'Project root identity changed before recovery' }; await persist(record); return }
    try {
      const lock = JSON.parse(await readFile(lockPath, 'utf8'))
      if (lock.pid !== process.pid && isProcessAlive(lock.pid)) { record.state = 'recovery-required'; record.error = { code: 'ACTIVE_OWNER_PROCESS', message: 'Another Local Agent process may still own this operation' }; await persist(record); return }
    } catch (error) { if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error }
    try {
      if (record.pendingTemporary) await rm(join(record.root, ...record.pendingTemporary.split('/')), { force: true }).catch(() => undefined)
      for (let index = record.appliedCount; index < record.actions.length; index += 1) {
        const action = record.actions[index], target = join(record.root, ...action.path.split('/')), info = await pathInfo(target)
        if (info?.isFile() && !info.isSymbolicLink() && sha256(await readFile(target)) === action.after.sha256) { record.appliedCount = index + 1; continue }
        const stillBefore = action.before.exists
          ? info?.isFile() && !info.isSymbolicLink() && sha256(await readFile(target)) === action.before.sha256
          : info === null
        if (stillBefore) break
        throw new ProjectConstraintOperationError('RECOVERY_TARGET_AMBIGUOUS', `Constraint target is neither planned nor applied: ${action.path}`, 409)
      }
      record.pendingTemporary = undefined; record.pendingActionId = undefined; await persist(record)
      await restore(record, { protectAfter: true }); record.state = 'rolled-back'; record.stage = 'startup-recovery'; record.rolledBackAt = timestamp(); record.result = 'PASS'; record.error = undefined; await persist(record); await rm(lockPath, { force: true })
    }
    catch (error) { record.state = 'recovery-required'; record.stage = 'startup-recovery'; record.result = 'BLOCKED'; record.error = { code: error.code || 'RECOVERY_FAILED', message: error.message }; await persist(record) }
  }

  const initialize = async () => {
    await mkdir(recordsRoot, { recursive: true, mode: 0o700 }); await loadKey()
    let names = new Array(); try { names = await readdir(recordsRoot) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    const recordNames = names.filter(value => /^[0-9a-f-]{36}\.json$/i.test(value))
    if (recordNames.length > maxRecords) throw new ProjectConstraintOperationError('OPERATION_RECORD_LIMIT', `Constraint operation history exceeds the configured limit of ${maxRecords}; recovery-safe cleanup is required`, 507)
    for (const name of recordNames) try {
      const record = JSON.parse(await readFile(join(recordsRoot, name), 'utf8'))
      if (validRecord(record)) records.set(record.operationId, record); else damagedRecords.add(name.replace(/\.json$/i, ''))
    } catch { damagedRecords.add(name.replace(/\.json$/i, '')) }
    for (const record of records.values()) if (!TERMINAL_STATES.has(record.state) && record.state !== 'recovery-required') await recoverRecord(record)
  }
  const ready = () => { if (!readyPromise) readyPromise = initialize(); return readyPromise }

  async function approve(planId, { planDigest } = {}) {
    await ready(); if (!safeId(planId) || typeof planDigest !== 'string') throw new ProjectConstraintOperationError('INVALID_APPROVAL', 'Plan ID and digest are required')
    for (const [id, item] of approvals) if (Date.parse(item.expiresAt) <= now()) approvals.delete(id)
    let context; try { context = resolvePlanContext(planId) } catch (error) { throw new ProjectConstraintOperationError(error.code || 'PLAN_NOT_FOUND', error.message, error.status || 404) }
    if (!context.plan.canApprove || context.plan.status !== 'awaiting-approval') throw new ProjectConstraintOperationError('PLAN_NOT_APPROVABLE', 'Constraint plan is blocked and cannot be approved', 409)
    if (context.plan.planDigest !== planDigest) throw new ProjectConstraintOperationError('PLAN_DIGEST_MISMATCH', 'Approval digest does not match the immutable plan', 409)
    while (approvals.size >= maxApprovals) approvals.delete(approvals.keys().next().value)
    const approval = Object.freeze({ schema: APPROVAL_SCHEMA, schemaVersion: 1, approvalId: randomUUID(), planId, planDigest, rootIdentity: context.rootIdentity, approvedAt: timestamp(), expiresAt: context.plan.expiresAt })
    approvals.set(approval.approvalId, approval); return approval
  }

  async function start({ planId, approvalId, idempotencyKey } = {}) {
    await ready(); if (!safeId(planId) || !safeId(approvalId) || !safeKey(idempotencyKey)) throw new ProjectConstraintOperationError('INVALID_OPERATION_REQUEST', 'Plan, approval, and a bounded idempotency key are required')
    if (damagedRecords.size) throw new ProjectConstraintOperationError('RECOVERY_RECORD_DAMAGED', 'Constraint recovery records are damaged; new writes are blocked until diagnostics are resolved', 503)
    for (const record of records.values()) if (record.idempotencyKey === idempotencyKey) {
      if (record.planId !== planId) throw new ProjectConstraintOperationError('IDEMPOTENCY_CONFLICT', 'Idempotency key is already bound to another plan', 409)
      return publicOperation(record)
    }
    if (records.size >= maxRecords) throw new ProjectConstraintOperationError('OPERATION_RECORD_LIMIT', `Constraint operation history reached the configured limit of ${maxRecords}; recovery-safe cleanup is required`, 507)
    const approval = approvals.get(approvalId)
    if (!approval || approval.planId !== planId || Date.parse(approval.expiresAt) <= now()) throw new ProjectConstraintOperationError('APPROVAL_MISSING_OR_EXPIRED', 'Constraint approval is missing, mismatched, or expired', 409)
    let context; try { context = resolvePlanContext(planId) } catch (error) { throw new ProjectConstraintOperationError(error.code || 'PLAN_NOT_FOUND', error.message, error.status || 404) }
    if (context.plan.planDigest !== approval.planDigest) throw new ProjectConstraintOperationError('PLAN_DIGEST_MISMATCH', 'Plan changed after approval', 409)
    const desiredFiles = context.desired, actions = context.plan.actions.map(action => ({ ...action, preview: undefined }))
    const operationId = randomUUID(), record = { schema: RECORD_SCHEMA, schemaVersion: RECORD_VERSION, operationId, planId, planDigest: context.plan.planDigest, rootIdentity: context.rootIdentity, root: context.root, idempotencyKey, pid: process.pid, state: 'preparing', stage: 'validate', result: 'NOT_RUN', createdAt: timestamp(), updatedAt: timestamp(), actions, appliedCount: 0, createdDirectories: [] }
    await persist(record)
    try { await acquire(record) }
    catch (error) { record.state = 'failed'; record.stage = 'lock'; record.result = 'FAIL'; record.error = { code: error.code || 'LOCK_FAILED', message: error.message }; await persist(record); throw error }
    let simulatedCrash = false
    try {
      await validateCurrent(record); await faultInjector('validated', publicOperation(record))
      let backupBytes = 0
      for (const action of actions) {
        const desired = desiredFiles.get(action.path); backupBytes += desired.length
        if (action.before.exists) {
          const content = await readFile(join(record.root, ...action.path.split('/'))); backupBytes += content.length
          if (backupBytes > maxBackupBytes) throw new ProjectConstraintOperationError('BACKUP_SIZE_LIMIT', `Constraint backups exceed ${maxBackupBytes} bytes`, 413)
          await writeProtected(record, action, 'before', content)
        }
        if (backupBytes > maxBackupBytes) throw new ProjectConstraintOperationError('BACKUP_SIZE_LIMIT', `Constraint backups exceed ${maxBackupBytes} bytes`, 413)
        await writeProtected(record, action, 'after', desired)
      }
      record.backupBytes = backupBytes; record.state = 'applying'; record.stage = 'write'; await persist(record); await faultInjector('prepared', publicOperation(record))
      for (let index = 0; index < actions.length; index += 1) {
        if (cancelled.has(operationId)) throw new ProjectConstraintOperationError('OPERATION_CANCELLED', 'Constraint operation was cancelled before the next file write', 409)
        const action = actions[index], target = join(record.root, ...action.path.split('/')), desired = desiredFiles.get(action.path)
        await ensureDirectParents(record.root, action.path, record.createdDirectories)
        record.pendingActionId = action.actionId
        record.pendingTemporary = action.before.exists ? `${action.path}.embedkit-operation-${operationId}-${action.actionId}.tmp` : undefined
        await persist(record)
        const current = await pathInfo(target)
        if (action.before.exists ? !current?.isFile() || current.isSymbolicLink() || sha256(await readFile(target)) !== action.before.sha256 : current !== null) throw new ProjectConstraintOperationError('PROJECT_CHANGED_DURING_OPERATION', `Constraint target changed during operation: ${action.path}`, 409)
        if (!action.before.exists) await writeFile(target, desired, { flag: 'wx' })
        else { const temporary = join(record.root, ...record.pendingTemporary.split('/')); await writeFile(temporary, desired, { flag: 'wx' }); await rename(temporary, target) }
        await faultInjector('action-written', { ...publicOperation(record), actionId: action.actionId })
        record.appliedCount = index + 1; record.pendingActionId = undefined; record.pendingTemporary = undefined; await persist(record); await faultInjector('action-applied', { ...publicOperation(record), actionId: action.actionId })
      }
      record.state = 'verifying'; record.stage = 'verify'; await persist(record)
      for (const action of actions) {
        const target = join(record.root, ...action.path.split('/')), info = await pathInfo(target)
        if (!info?.isFile() || info.isSymbolicLink() || sha256(await readFile(target)) !== action.after.sha256) throw new ProjectConstraintOperationError('FINAL_VERIFICATION_FAILED', `Constraint target verification failed: ${action.path}`, 500)
      }
      record.state = 'completed'; record.stage = 'complete'; record.result = 'PASS'; record.completedAt = timestamp(); await persist(record); return publicOperation(record)
    } catch (error) {
      if (error?.simulateCrash) { simulatedCrash = true; throw error }
      try { await restore(record); record.state = 'rolled-back'; record.stage = 'automatic-rollback'; record.result = 'FAIL'; record.rolledBackAt = timestamp(); record.error = { code: error.code || 'OPERATION_FAILED', message: error.message }; await persist(record) }
      catch (restoreError) { record.state = 'recovery-required'; record.stage = 'automatic-rollback'; record.result = 'BLOCKED'; record.error = { code: restoreError.code || 'ROLLBACK_FAILED', message: restoreError.message }; await persist(record) }
      throw error
    } finally { cancelled.delete(operationId); if (!simulatedCrash) await release(record) }
  }

  async function get(operationId) { await ready(); if (!safeId(operationId) || !records.has(operationId)) throw new ProjectConstraintOperationError('OPERATION_NOT_FOUND', 'Constraint operation was not found', 404); return publicOperation(records.get(operationId)) }
  async function cancel(operationId) { await ready(); const record = records.get(operationId); if (!record) throw new ProjectConstraintOperationError('OPERATION_NOT_FOUND', 'Constraint operation was not found', 404); if (TERMINAL_STATES.has(record.state)) return { cancelled: false, state: record.state }; cancelled.add(operationId); return { cancelled: true, state: record.state } }
  async function rollback(operationId) {
    await ready(); const record = records.get(operationId)
    if (!record) throw new ProjectConstraintOperationError('OPERATION_NOT_FOUND', 'Constraint operation was not found', 404)
    if (record.state !== 'completed') throw new ProjectConstraintOperationError('ROLLBACK_NOT_AVAILABLE', 'Only a completed constraint operation can be rolled back', 409)
    await acquire(record)
    try { await restore(record, { protectAfter: true }); record.state = 'rolled-back'; record.stage = 'manual-rollback'; record.result = 'PASS'; record.rolledBackAt = timestamp(); await persist(record); return publicOperation(record) }
    finally { await release(record) }
  }
  async function listRecovery() { await ready(); return { schema: 'embedkit.constraint-recovery-list', schemaVersion: 1, records: [...records.values()].filter(item => item.state === 'recovery-required').map(publicOperation), damagedRecords: [...damagedRecords].map(operationId => ({ operationId, code: 'RECOVERY_RECORD_DAMAGED' })) } }
  async function resolveRecovery(operationId, { decision } = {}) {
    await ready(); if (decision !== 'rollback') throw new ProjectConstraintOperationError('INVALID_RECOVERY_DECISION', 'Only an explicit rollback recovery decision is supported')
    const record = records.get(operationId); if (!record || record.state !== 'recovery-required') throw new ProjectConstraintOperationError('RECOVERY_NOT_FOUND', 'Recovery record was not found', 404)
    await recoverRecord(record); return publicOperation(record)
  }
  return Object.freeze({ ready, approve, start, get, cancel, rollback, listRecovery, resolveRecovery })
}
