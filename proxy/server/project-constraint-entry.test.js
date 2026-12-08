import assert from 'node:assert/strict'
import test from 'node:test'
import { inspectConstraintEntry, mergeConstraintEntry, PROJECT_CONSTRAINT_BEGIN, PROJECT_CONSTRAINT_END, PROJECT_CONSTRAINT_LEGACY_ROUTE, PROJECT_CONSTRAINT_ROUTE } from './project-constraint-entry.js'

test('classifies absent, current, changed, duplicate, incomplete, and invalid managed entries', () => {
  assert.equal(inspectConstraintEntry(Buffer.from('# User rules\n')).governanceStatus, 'project-customized')
  assert.equal(inspectConstraintEntry(Buffer.from(`${PROJECT_CONSTRAINT_ROUTE}\n`)).governanceStatus, 'current')
  assert.deepEqual(inspectConstraintEntry(Buffer.from(`${PROJECT_CONSTRAINT_ROUTE.replace('开始任务时', 'changed')}\n`)), { governanceStatus: 'managed-modified', issueCodes: ['managed-block-changed'] })
  assert.deepEqual(inspectConstraintEntry(Buffer.from(`${PROJECT_CONSTRAINT_ROUTE}\n${PROJECT_CONSTRAINT_ROUTE}\n`)), { governanceStatus: 'managed-modified', issueCodes: ['managed-block-invalid'] })
  assert.deepEqual(inspectConstraintEntry(Buffer.from(`${PROJECT_CONSTRAINT_BEGIN}\nmissing end\n`)), { governanceStatus: 'managed-modified', issueCodes: ['managed-block-invalid'] })
  assert.deepEqual(inspectConstraintEntry(Buffer.from(`${PROJECT_CONSTRAINT_END}\n${PROJECT_CONSTRAINT_BEGIN}\n`)), { governanceStatus: 'managed-modified', issueCodes: ['managed-block-invalid'] })
  assert.deepEqual(inspectConstraintEntry(Buffer.from([0xff, 0xfe])), { governanceStatus: 'unsupported', issueCodes: ['invalid-utf8'] })
})

test('keeps the single managed entry self-contained and upgrades the recognized legacy route in place', () => {
  assert.match(PROJECT_CONSTRAINT_ROUTE, /项目专属约束（PROJECT-OWNED）/)
  assert.match(PROJECT_CONSTRAINT_ROUTE, /EmbedKit 通用约束（EMBEDKIT-GENERAL）/)
  assert.match(PROJECT_CONSTRAINT_ROUTE, /合并与冲突规则（MERGE）/)
  assert.doesNotMatch(PROJECT_CONSTRAINT_ROUTE, /\.ai-engineering\//)
  assert.deepEqual(inspectConstraintEntry(Buffer.from(PROJECT_CONSTRAINT_LEGACY_ROUTE)), { governanceStatus: 'legacy-recognized', issueCodes: ['managed-block-upgrade-available'] })

  const original = Buffer.from(`# Project rules\r\n\r\nKeep exactly.\r\n\r\n${PROJECT_CONSTRAINT_LEGACY_ROUTE.replaceAll('\n', '\r\n')}\r\n`)
  const merged = mergeConstraintEntry(original).toString('utf8')
  assert.match(merged, /^# Project rules\r\n\r\nKeep exactly\.\r\n/)
  assert.ok(merged.includes(PROJECT_CONSTRAINT_ROUTE.replaceAll('\n', '\r\n')))
  assert.doesNotMatch(merged, /\.ai-engineering\//)
})

test('recognizes CRLF managed blocks and preserves BOM, newline style, and project content while merging', () => {
  const currentCrlf = Buffer.from(`Project header\r\n\r\n${PROJECT_CONSTRAINT_ROUTE.replaceAll('\n', '\r\n')}\r\n`)
  assert.equal(inspectConstraintEntry(currentCrlf).governanceStatus, 'current')

  const bom = Buffer.from([0xef, 0xbb, 0xbf]), original = Buffer.concat([bom, Buffer.from('# 用户规则\r\n\r\n保留内容。\r\n')])
  const merged = mergeConstraintEntry(original)
  assert.deepEqual(merged.subarray(0, 3), bom)
  const text = merged.subarray(3).toString('utf8')
  assert.match(text, /^# 用户规则\r\n\r\n保留内容。\r\n/)
  assert.ok(text.includes(PROJECT_CONSTRAINT_ROUTE.replaceAll('\n', '\r\n')))
  assert.equal(/(^|[^\r])\n/.test(text), false)
  assert.deepEqual(mergeConstraintEntry(merged), merged)
})
