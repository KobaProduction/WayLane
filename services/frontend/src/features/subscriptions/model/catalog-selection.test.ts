import { describe, expect, it } from 'bun:test'
import { canApplyBatch, canConfirmBatch, subscriptionSelection } from './catalog-selection'

const local = { uuid: 'local', managed: false }
const core = { uuid: 'managed', managed: true }
const rights = { canUpdate: true, canDelete: true, canResetUsage: true, canReissue: true }

describe('subscription UUID selection', () => {
  it('uses the visible UUIDs, not the old row count after refresh', () => {
    const next = subscriptionSelection([local, core], { local: true, gone: true })
    expect(next.uuids).toEqual(['local'])
    expect(next.pageSelected).toBe(false)
    expect(next.togglePage()).toEqual({ local: true, managed: true })
    expect(subscriptionSelection([local, core], next.togglePage()).togglePage()).toEqual({})
    expect(subscriptionSelection([], next.visible).uuids).toEqual([])
    expect(subscriptionSelection([local], {}).pageSelected).toBe(false)
  })

  it('requires the exact pending set even if the new selection is the same size', () => {
    const current = subscriptionSelection([local], { local: true })
    expect(canConfirmBatch({ action: 'delete', uuids: ['local'] }, current, rights)).toBe(true)
    expect(canConfirmBatch({ action: 'delete', uuids: ['gone'] }, current, rights)).toBe(false)
    expect(canConfirmBatch({ action: 'delete', uuids: ['local', 'gone'] }, current, rights)).toBe(false)
    expect(canConfirmBatch({ action: 'delete', uuids: [] }, subscriptionSelection([], {}), rights)).toBe(false)
  })

  it('rechecks Core ownership and action-specific permissions at confirmation', () => {
    const selected = subscriptionSelection([local, core], { local: true, managed: true })
    expect(canConfirmBatch({ action: 'disable', uuids: selected.uuids }, selected, rights)).toBe(false)
    expect(canApplyBatch('enable', rights, true)).toBe(false)
    expect(canApplyBatch('reset_usage', rights, true)).toBe(false)
    expect(canApplyBatch('reissue', rights, true)).toBe(true)
    expect(canApplyBatch('delete', rights, true)).toBe(true)
    expect(canConfirmBatch({ action: 'delete', uuids: selected.uuids }, selected, { ...rights, canDelete: false })).toBe(false)
    expect(canApplyBatch('reissue', { ...rights, canReissue: false }, false)).toBe(false)
    expect(canApplyBatch('reset_usage', { ...rights, canResetUsage: false }, false)).toBe(false)
    expect(canApplyBatch('enable', { ...rights, canUpdate: false }, false)).toBe(false)
  })
})
