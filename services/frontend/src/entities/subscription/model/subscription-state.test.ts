import { test } from 'node:test'
import assert from 'node:assert/strict'
import { subscriptionState, type Subscription } from './subscription'

const base: Subscription = {
  uuid: 'sub', technical_status: 'active', managed: false, entitlement: 'payment_required',
  entitlement_revision: 0, group_ids: [], device_limit: null, effective_device_limit: null,
  expire_at: null, traffic_limit: null, device_tracking: false,
}

test('standalone default displays only the actual subscription status', () => {
  assert.equal(subscriptionState(base).status, 'active')
  assert.equal(subscriptionState({ ...base, payment_required: true }).label, 'subscriptionState_payment_required')
  assert.equal(subscriptionState({ ...base, managed: true }).label, 'subscriptionState_payment_required')
  assert.equal(subscriptionState({ ...base, technical_status: 'expired', payment_required: true }).status, 'expired')
})
