import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { settingsMutation } from './settings-mutation'

test('settings forms submit only their own section in one generated API envelope', () => {
  const subscription = { update_interval: 48 }
  const hwid = { enabled: false }
  const general = { default_method: 'example' }
  const webhook = { days_left: [4, 3], enable: true }
  const draft = { subscription, hwid, general, webhook }
  for (const payload of [draft, { data: draft }]) {
    assert.deepEqual(settingsMutation('general', payload), { data: { general } })
    assert.deepEqual(settingsMutation('webhook', payload), { data: { webhook } })
  }
})

test('local preferences, independent endpoints and invalid forms never produce a settings write', () => {
  for (const section of ['theme', 'trafficAccounting', 'cleanup'] as const) {
    assert.equal(settingsMutation(section, { [section]: {} }), null)
  }
  for (const draft of [null, [], { subscription: {} }, { hwid: false }, { data: { general: [] } }]) {
    assert.equal(settingsMutation('general', draft), null)
  }
})

test('obsolete Access sections cannot be written through global settings, even from a stale caller', () => {
  const staleSettingsMutation = settingsMutation as (section: string, value: unknown) => unknown
  assert.equal(staleSettingsMutation('subscriptions', { subscription: { update_interval: 48 } }), null)
  assert.equal(staleSettingsMutation('hwid', { hwid: { device_limit: 2 } }), null)
})
