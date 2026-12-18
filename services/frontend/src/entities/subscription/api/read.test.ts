import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchesSubscriptionUuid } from './read'
import { subscriptionStatusKey, type Subscription } from '../model/subscription'

const record: Subscription = {
  uuid: 'a1100000-0000-4000-8000-000000000001', managed: true, entitlement: 'payment_required',
  entitlement_revision: 4, group_ids: [], technical_status: 'disabled', expire_at: null,
  traffic_limit: null, device_tracking: false, device_limit: null, effective_device_limit: null,
}

test('the canonical detail adapter matches the selected subscription and not another response', () => {
  assert.equal(matchesSubscriptionUuid(record, record.uuid.toUpperCase()), true)
  assert.equal(matchesSubscriptionUuid(record, 'a1100000-0000-4000-8000-000000000002'), false)
  assert.equal(matchesSubscriptionUuid(undefined, record.uuid), false)
})

test('the canonical subscription projects known and unrecognized wire technical states', () => {
  assert.equal(subscriptionStatusKey(record.technical_status), 'subscriptionOperator.technicalStates.disabled')
  assert.equal(subscriptionStatusKey('unknown-next-version'), 'subscriptionOperator.technicalStates.unknown')
  assert.equal(subscriptionStatusKey(null), 'subscriptionOperator.technicalStates.unknown')
})
