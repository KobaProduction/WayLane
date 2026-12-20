import { expect, test } from 'bun:test'
import type { ServerAssignment } from '@/entities/node'
import { failureNotice } from './core-change-error'
import { matchReceipt, switchPayload, verifySwitch, readProgress } from './core-progress'

const target = { engine: 'xray' as const, generation: 3 }
const row = { ...target, runtime_status: 'running', action: 'deploy', applied_generation: 3,
  reported_at: '2026-12-19T13:15:00Z' } as ServerAssignment

test('progress is scoped to the target engine and generation and accepts only known events', () => {
  const update = { ...target, stage: 'pulling' }
  expect(readProgress(update, target)).toBe('pulling')
  expect(readProgress({ ...update, engine: 'blazecore' }, target)).toBeUndefined()
  expect(readProgress({ ...update, generation: 4 }, target)).toBeUndefined()
  expect(readProgress({ ...update, stage: 'complete' }, target)).toBeUndefined()
})

test('only the matching receipt can advance a core change', () => {
  expect(matchReceipt([row], target, false)).toBe(row)
  expect(matchReceipt([row], target, true)).toBeUndefined()
  expect(matchReceipt([{ ...row, applied_generation: 2 }], target, false)).toBeUndefined()
  expect(matchReceipt([{ ...row, generation: 2 }], target, false)).toBeUndefined()
  expect(() => matchReceipt([{ ...row, generation: 4 }], target, false)).toThrow()
  expect(() => matchReceipt([{ ...row, runtime_status: 'error' }], target, false)).toThrow()
})


test('a panel rejection is distinct from an unconfirmed node command', () => {
  const rejected = { status: 409, data: { detail: { code: 'catalog_changed' } } }
  expect(failureNotice(rejected, 'preparing')).toBe('coreChange.releaseChanged')
  expect(failureNotice(rejected, 'installing')).toBe('coreChange.releaseChanged')
  expect(failureNotice({ status: 409 }, 'installing')).toBe('coreChange.rejected')
  expect(failureNotice(new Error('Receipt timed out'), 'installing')).toBe('coreChange.failed')
})

test('a different switch receipt cannot finish the current operation', () => {
  const expected = { ...target, operation_id: 'chosen', version: '0.33', status: 'staging' }
  const result = { ...expected, status: 'ok' }
  expect(verifySwitch(result, expected)).toBe(result)
  for (const mismatch of [{ operation_id: 'other' }, { generation: 1 }, { engine: 'blazecore' as const }, { version: '0.34' }]) {
    expect(() => verifySwitch({ ...result, ...mismatch }, expected)).toThrow()
  }
  expect(() => verifySwitch(null, expected)).toThrow()
})

test('profile-only switches keep the pinned image and fence the assignment and selected document', () => {
  const current = { ...row, runtime_status: 'disabled', config_id: '13', profile_revision: null }
  const saved = { id: 'doc', name: 'Blue', revision: 7, native_summary: {}, editor_format: 'json-v1' as const }
  const config = { engine: 'blazecore' as const, id: saved.id, name: saved.name, saved, portable: true }
  const request = switchPayload({ ...target, current, config })
  expect(request.target).toEqual({ engine: 'xray', expected_generation: 3 })
  expect(request.config).toEqual({ id: 'doc', revision: 7 })
  expect(request.source).toMatchObject({ engine: 'xray', generation: 3, status: 'disabled', config_id: '13' })
  expect(failureNotice({ status: 409, data: { detail: { code: 'rollback_unavailable' } } }, 'staging')).toBe('coreChange.rollbackUnavailable')
})

test('release switches keep the reviewed ID, revision and BlazeCore digest', () => {
  const choice = { release_id: 'gh:1', catalog_revision: 'reviewed', expected_digest: 'sha256:example' }
  const image = { id: 'gh:1', tag: 'v1.2', choice, channel: 'stable', blocked: false, notice: '' }
  const change = { ...target, current: row, image }
  expect(switchPayload(change).target).toEqual({ engine: 'xray', expected_generation: 3, release_id: 'gh:1', catalog_revision: 'reviewed' })
  expect(switchPayload({ ...change, engine: 'blazecore', generation: 0 }).target).toEqual({
    engine: 'blazecore', expected_generation: 0, release: { id: 'gh:1', catalog_revision: 'reviewed', expected_digest: 'sha256:example' },
  })
})
