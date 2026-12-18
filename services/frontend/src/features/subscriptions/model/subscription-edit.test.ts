import { expect, test } from 'bun:test'
import type { ProductSubscription } from './product-subscriptions'
import { isSubscriptionDraftChanged, subscriptionEditDraft, subscriptionPatch, validSubscriptionLimit } from './subscription-edit'

const item: ProductSubscription = {
  uuid: '10000000-0000-4000-8000-000000000001', managed: false, entitlement: 'payment_required',
  entitlement_revision: 0, technical_status: 'active', expire_at: null, traffic_limit: 12, effective_device_limit: null,
  device_tracking: true, device_limit: null, group_ids: [8, 2],
}

test('standalone edit uses exact loaded revision, preserves current groups and writes only deliberate changes', () => {
  const initial = subscriptionEditDraft(item)
  expect(isSubscriptionDraftChanged(initial, { ...initial, groups: [2, 8] })).toBe(false)
  expect(subscriptionPatch('old', initial, { ...initial, groups: [8, 2, 3], devices: '0' }))
    .toEqual({ expected_version: 'old', group_ids: [8, 2, 3], device_limit: 0 })
  expect(subscriptionPatch('new', initial, { ...initial, traffic: '' }))
    .toEqual({ expected_version: 'new', traffic_limit: null })
})

test('only exact nonnegative safe integer input is submitted for limits', () => {
  expect(['', '0', '200'].map(validSubscriptionLimit)).toEqual([true, true, true])
  expect(['-1', '1.2', '1e6', '9007199254740993'].map(validSubscriptionLimit)).toEqual([false, false, false, false])
})
