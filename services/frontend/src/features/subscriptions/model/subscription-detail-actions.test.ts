import { expect, test } from 'bun:test'
import { detailActionOptions, singleActionSelection, subscriptionDetailRights } from './subscription-detail-actions'

const active = { managed: false, technical_status: 'active' }
const readOnly = { canUpdate: false, canResetUsage: false, canReissue: false }
const writer = { canUpdate: true, canResetUsage: true, canReissue: true }

test('a detail action applies solely to the open subscription', () => {
  expect(singleActionSelection({ uuid: 'detail-42', action: 'disable' })).toEqual({ action: 'disable', uuids: ['detail-42'] })
})

test('enabled and disabled subscriptions offer the opposite technical action, not an entitlement change', () => {
  expect(detailActionOptions(active, writer)).toEqual(['disable', 'reset_usage', 'reissue'])
  expect(detailActionOptions({ ...active, technical_status: 'disabled' }, writer)).toEqual(['enable', 'reset_usage', 'reissue'])
  expect(detailActionOptions({ ...active, technical_status: 'unexpected' }, writer)).toEqual(['reset_usage', 'reissue'])
})

test('read-only, reset-only, and managed records never expose unsupported technical operations', () => {
  expect(detailActionOptions(active, readOnly)).toEqual([])
  expect(detailActionOptions(active, { ...readOnly, canResetUsage: true })).toEqual(['reset_usage'])
  expect(detailActionOptions({ ...active, managed: true }, writer)).toEqual(['reissue'])
})

test('only permissions on the opened subscription enable actions', () => {
  const foreign = subscriptionDetailRights({ allowed_actions: ['hwids.read'] })
  expect(foreign.canReadDevices).toBe(true)
  expect(foreign.canManageDevices).toBe(false)
  expect(foreign.canUpdate).toBe(false)
  expect(detailActionOptions(active, foreign)).toEqual([])
  expect(detailActionOptions(active, subscriptionDetailRights({}))).toEqual([])
  const own = subscriptionDetailRights({ allowed_actions: ['subscriptions.update', 'hwids.read', 'hwids.delete'] })
  expect(own.canManageDevices).toBe(true)
  expect(detailActionOptions(active, own)).toEqual(['disable'])
})
