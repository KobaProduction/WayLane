import { type Subscription } from '@/entities/subscription'
import { expect, test } from 'bun:test'
import {
  isSubscriptionDraftChanged, subscriptionEditDraft, subscriptionPatch, trafficLimitBytes,
  trafficLimitInput, trafficUnits, validSubscriptionLimit,
} from './subscription-edit'

const item: Subscription = {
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

test('notes are trimmed, cleared explicitly and omitted on unrelated changes', () => {
  const initial = subscriptionEditDraft({ ...item, note: 'Дом' })
  expect(isSubscriptionDraftChanged(initial, { ...initial, note: ' Дом ' })).toBe(false)
  expect(isSubscriptionDraftChanged(initial, { ...initial, note: '' })).toBe(true)
  expect(subscriptionPatch('v', initial, { ...initial, note: '  ' })).toEqual({ expected_version: 'v', note: null })
  expect(subscriptionPatch('v', initial, { ...initial, note: ' A ' })).toEqual({ expected_version: 'v', note: 'A' })
  expect(subscriptionPatch('v', initial, { ...initial, devices: '1' })).toEqual({ expected_version: 'v', device_limit: 1 })
})

test('traffic editor offers MiB, GiB and TiB with GiB as the unlimited default', () => {
  expect(trafficUnits.map(unit => unit.scale)).toEqual([2 ** 20, 2 ** 30, 2 ** 40])
  expect(trafficLimitInput('')).toEqual({ scale: 2 ** 30, value: '' })
  expect(trafficLimitInput('524288000')).toEqual({ scale: 2 ** 20, value: '500' })
  expect(trafficLimitInput('4294967296')).toEqual({ scale: 2 ** 30, value: '4' })
  expect(trafficLimitInput('1649267441664')).toEqual({ scale: 2 ** 40, value: '1.5' })
})

test('old quotas round-trip and fractional TiB edits submit integer bytes', () => {
  for (const traffic of ['1', '12', '1500000000', '1099511627777', '9007199254740991']) {
    const { value, scale } = trafficLimitInput(traffic)
    expect(trafficLimitBytes(value, scale)).toBe(traffic)
  }
  const initial = subscriptionEditDraft(item)
  const traffic = trafficLimitBytes('1,5', 2 ** 40)
  expect(subscriptionPatch('v', initial, { ...initial, traffic })).toEqual({ expected_version: 'v', traffic_limit: 1649267441664 })
  expect(trafficLimitBytes('0.1', 2 ** 20)).toBe('104858')
  expect(trafficLimitBytes('', 2 ** 30)).toBe('')
  for (const value of ['-2', '1e3', '8192', '0.00000000000001']) {
    expect(validSubscriptionLimit(trafficLimitBytes(value, 2 ** 40))).toBe(false)
  }
})

test('only exact nonnegative safe integer input is submitted for limits', () => {
  expect(['', '0', '200'].map(validSubscriptionLimit)).toEqual([true, true, true])
  expect(['-1', '1.2', '1e6', '9007199254740993'].map(validSubscriptionLimit)).toEqual([false, false, false, false])
})
