import { randomUUID } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { PROJECT_CONSTRAINT_ROUTE, mergeConstraintEntry } from './project-constraint-entry.js'
import { buildMergedConstraintDocument, collectMergedConstraintSources, MERGED_CONSTRAINT_PATH, MERGED_CONSTRAINT_SOURCE_PATHS } from './project-constraint-merged.js'
import { collectConstraintPackage, sha256 } from './project-constraint-package.js'

const BLOCKING_STATUSES = new Set(['legacy-unknown', 'managed-modified', 'conflict', 'unsupported'])

export class ProjectConstraintPlanError extends Error {
  constructor(code, message, status = 400) { super(message); this.name = 'ProjectConstraintPlanError'; this.code = code; this.status = status }
}

const deepFreeze = value => {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const child of Object.values(value)) deepFreeze(child)
  return value
}

async function pathInfo(path) { try { return await lstat(path) } catch (error) { if (error?.code === 'ENOENT') return null; throw error } }

async function readDirectFile(root, relativePath) {
  const segments = relativePath.split('/'), target = join(root, ...segments)
  let current = root
  for (let index = 0; index < segments.length; index += 1) {
    current = join(current, segments[index])
    const info = await pathInfo(current)
    if (!info) return null
    if (info.isSymbolicLink()) throw new ProjectConstraintPlanError('UNSAFE_PLAN_TARGET', `Plan target uses an indirect path: ${relativePath}`, 409)
    if (index < segments.length - 1 && !info.isDirectory()) throw new ProjectConstraintPlanError('UNSAFE_PLAN_TARGET', `Plan target parent is not a directory: ${relativePath}`, 409)
  }
  const info = await pathInfo(target)
  if (!info?.isFile()) throw new ProjectConstraintPlanError('UNSAFE_PLAN_TARGET', `Plan target is not a direct file: ${relativePath}`, 409)
  return readFile(target)
}

const digestPlan = input => sha256(JSON.stringify(input))

export function createProjectConstraintPlanner({ sourceRoot, getSelection, resolveAuditContext, adapterRegistry, now = Date.now, planTtlMs = 10 * 60 * 1000, maxPlans = 32, maxActions = 128, maxPreviewBytes = 2 * 1024 * 1024 } = {}) {
  if (!sourceRoot || typeof getSelection !== 'function' || typeof resolveAuditContext !== 'function' || !adapterRegistry) throw new Error('Constraint planner requires package, authorization, audit, and adapter dependencies')
  if (![planTtlMs, maxPlans, maxActions, maxPreviewBytes].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('Constraint planner limits must be positive safe integers')
  const plans = new Map(), contexts = new Map()
  const remove = id => { plans.delete(id); contexts.delete(id) }
  const prune = () => { const timestamp = now(); for (const [id, plan] of plans) if (Date.parse(plan.expiresAt) <= timestamp) remove(id) }
  const store = (plan, context) => { prune(); while (plans.size >= maxPlans) remove(plans.keys().next().value); plans.set(plan.planId, plan); contexts.set(plan.planId, context) }

  async function create({ auditId, adapterIds } = {}) {
    if (typeof auditId !== 'string') throw new ProjectConstraintPlanError('INVALID_AUDIT_ID', 'An audit ID is required')
    let context
    try { context = resolveAuditContext(auditId) }
    catch (error) { if (error?.name === 'ProjectConstraintAuditError') throw new ProjectConstraintPlanError(error.code, error.message, error.status); throw error }
    let adapters
    try { adapters = adapterRegistry.resolve(adapterIds) }
    catch (error) { throw new ProjectConstraintPlanError('INVALID_ADAPTER_SELECTION', error.message) }
    let selection
    try { selection = getSelection(context.selectionId, 'directory') }
    catch { throw new ProjectConstraintPlanError('SELECTION_NOT_AUTHORIZED', 'Directory authorization expired after the audit', 403) }
    const root = await realpath(resolve(selection.path))
    if (root !== context.root) throw new ProjectConstraintPlanError('AUDIT_AUTHORIZATION_CHANGED', 'The authorized project root changed after the audit', 409)
    const { files, packageDigest } = await collectConstraintPackage(resolve(sourceRoot))
    if (packageDigest !== context.result.packageDigest) throw new ProjectConstraintPlanError('PACKAGE_CHANGED_AFTER_AUDIT', 'The constraint package changed after the audit', 409)
    const selectedPaths = new Map()
    for (const adapter of adapters) for (const path of adapter.targetPaths) selectedPaths.set(path, adapter.id)
    const auditItems = new Map(context.result.items.map(item => [item.path, item]))
    const relevantPaths = new Set([...selectedPaths.keys(), ...MERGED_CONSTRAINT_SOURCE_PATHS])
    const blockingItems = context.result.items.filter(item => relevantPaths.has(item.path) && BLOCKING_STATUSES.has(item.governanceStatus))
    const timestamp = now(), expiresAtMs = Math.min(timestamp + planTtlMs, Date.parse(context.result.expiresAt)), planId = randomUUID()
    if (blockingItems.length) {
      const issueCodes = [...new Set(blockingItems.flatMap(item => item.issueCodes))].sort()
      const core = { auditId, packageDigest, adapterIds: adapters.map(item => item.id), status: 'blocked', issueCodes }
      const plan = deepFreeze({
        schema: 'embedkit.constraint-integration-plan', schemaVersion: 1, planId, planDigest: digestPlan(core),
        createdAt: new Date(timestamp).toISOString(), expiresAt: new Date(expiresAtMs).toISOString(), status: 'blocked', canApprove: false,
        approval: { status: 'blocked-by-audit', requiresDigest: true }, audit: { auditId, packageDigest },
        adapters: adapters.map(item => ({ id: item.id, adapterVersion: item.adapterVersion, client: item.client })),
        summary: { targets: selectedPaths.size, actions: 0, creates: 0, updates: 0, unchanged: 0, previewBytes: 0, blocking: blockingItems.length },
        blockingItems: blockingItems.map(item => ({ path: item.path, governanceStatus: item.governanceStatus, issueCodes: item.issueCodes })),
        actions: [], limits: { maxActions, maxPreviewBytes },
      })
      store(plan, { plan, root, selectionId: context.selectionId, rootIdentity: context.result.rootIdentity, desired: new Map() }); return plan
    }

    const actions = [], unchanged = [], desiredFiles = new Map()
    let previewBytes = 0, mergedSources
    for (const [relativePath, adapterId] of [...selectedPaths].sort(([left], [right]) => left.localeCompare(right))) {
      const auditItem = auditItems.get(relativePath)
      if (!auditItem) throw new ProjectConstraintPlanError('AUDIT_TARGET_MISSING', `Audit did not cover plan target: ${relativePath}`, 409)
      const current = await readDirectFile(root, relativePath)
      if ((auditItem.kind === 'missing') !== (current === null) || (current && auditItem.sha256 !== sha256(current))) throw new ProjectConstraintPlanError('PROJECT_CHANGED_AFTER_AUDIT', `Project target changed after audit: ${relativePath}`, 409)
      const source = files.get(relativePath)
      if (!source && relativePath !== MERGED_CONSTRAINT_PATH) throw new ProjectConstraintPlanError('ADAPTER_SOURCE_MISSING', `Constraint package does not provide adapter target: ${relativePath}`, 500)
      if (relativePath === MERGED_CONSTRAINT_PATH && !mergedSources) {
        mergedSources = await collectMergedConstraintSources(root, { managedSourceFiles: files })
        const present = new Map(mergedSources.map(item => [item.path, item]))
        for (const path of MERGED_CONSTRAINT_SOURCE_PATHS) {
          const item = auditItems.get(path), collected = present.get(path)
          if (!item || (collected ? item.sha256 !== collected.sha256 : item.kind !== 'missing')) throw new ProjectConstraintPlanError('PROJECT_CHANGED_AFTER_AUDIT', `Project constraint source changed after audit: ${path}`, 409)
        }
      }
      const desired = relativePath === MERGED_CONSTRAINT_PATH
        ? Buffer.from(buildMergedConstraintDocument(mergedSources), 'utf8')
        : relativePath === 'AGENTS.md'
        ? current === null ? Buffer.from(`${PROJECT_CONSTRAINT_ROUTE}\n`, 'utf8') : mergeConstraintEntry(current)
        : current === null ? source : relativePath.startsWith('.ai-engineering/') ? source : mergeConstraintEntry(current, source)
      if (current && sha256(current) === sha256(desired)) { unchanged.push(relativePath); continue }
      const previewContent = relativePath === MERGED_CONSTRAINT_PATH
        ? `# AI 合并约束预览\n\n将从以下项目规则入口生成 ${MERGED_CONSTRAINT_PATH}：\n${mergedSources.map(item => `- ${item.path} · ${item.sha256}`).join('\n') || '- 未发现现有 AI 规则入口'}\n\n项目规则正文不会通过计划 API 返回。`
        : relativePath.startsWith('.ai-engineering/') ? desired.toString('utf8') : PROJECT_CONSTRAINT_ROUTE
      previewBytes += Buffer.byteLength(previewContent)
      if (actions.length + 1 > maxActions) throw new ProjectConstraintPlanError('PLAN_ACTION_LIMIT', `Constraint plan exceeds ${maxActions} actions`, 413)
      if (previewBytes > maxPreviewBytes) throw new ProjectConstraintPlanError('PLAN_PREVIEW_LIMIT', `Constraint plan preview exceeds ${maxPreviewBytes} bytes`, 413)
      actions.push({
        actionId: `file-${String(actions.length + 1).padStart(3, '0')}`, operation: current === null ? 'create' : 'update', path: relativePath,
        owner: relativePath === MERGED_CONSTRAINT_PATH || relativePath.startsWith('.ai-engineering/') ? 'package-managed' : 'project-owned', adapterId,
        before: current === null ? { exists: false } : { exists: true, sha256: sha256(current), byteLength: current.length },
        after: { sha256: sha256(desired), byteLength: desired.length },
        preview: { encoding: 'utf-8', rendering: relativePath === MERGED_CONSTRAINT_PATH ? 'redacted-generated-target' : relativePath.startsWith('.ai-engineering/') ? 'complete-target' : 'append-managed-block', content: previewContent },
      })
      desiredFiles.set(relativePath, Buffer.from(desired))
    }
    const core = { auditId, packageDigest, adapterIds: adapters.map(item => item.id), actions: actions.map(({ preview, ...action }) => ({ ...action, previewSha256: sha256(preview.content) })) }
    const plan = deepFreeze({
      schema: 'embedkit.constraint-integration-plan', schemaVersion: 1, planId, planDigest: digestPlan(core),
      createdAt: new Date(timestamp).toISOString(), expiresAt: new Date(expiresAtMs).toISOString(), status: 'awaiting-approval', canApprove: true,
      approval: { status: 'not-approved', requiresDigest: true }, audit: { auditId, packageDigest },
      adapters: adapters.map(item => ({ id: item.id, adapterVersion: item.adapterVersion, client: item.client })),
      summary: { targets: selectedPaths.size, actions: actions.length, creates: actions.filter(item => item.operation === 'create').length, updates: actions.filter(item => item.operation === 'update').length, unchanged: unchanged.length, previewBytes, blocking: 0 },
      unchangedPaths: unchanged, actions, limits: { maxActions, maxPreviewBytes },
    })
    store(plan, { plan, root, selectionId: context.selectionId, rootIdentity: context.result.rootIdentity, desired: desiredFiles }); return plan
  }

  function get(planId) {
    if (typeof planId !== 'string' || !/^[0-9a-f-]{36}$/i.test(planId)) throw new ProjectConstraintPlanError('INVALID_PLAN_ID', 'Plan ID is invalid')
    prune(); const plan = plans.get(planId)
    if (!plan) throw new ProjectConstraintPlanError('PLAN_NOT_FOUND', 'Constraint plan is missing or expired', 404)
    return plan
  }
  function resolveContext(planId) { get(planId); return contexts.get(planId) }
  return Object.freeze({ create, get, resolveContext })
}
