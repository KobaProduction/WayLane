import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { settingsNavigation } from './settings-navigation'

test('the default path and visible settings tabs follow independent permissions', () => {
  const restricted = settingsNavigation('/settings/subscriptions', false, false)
  assert.deepEqual(restricted.tabs.map(tab => tab.id), ['theme'])
  assert.equal(restricted.activeTab, 'theme')
  const generalOnly = settingsNavigation('/settings', false, true)
  assert.deepEqual(generalOnly.tabs.map(tab => tab.id), ['general', 'theme'])
  assert.equal(generalOnly.activeTab, 'general')
  const withoutGeneral = settingsNavigation('/settings/general', true, false)
  assert.equal(withoutGeneral.activeTab, 'theme')
  assert.equal(withoutGeneral.tabs.some(tab => tab.id === 'general'), false)
})

test('route parameters map to the active form even with a trailing slash', () => {
  const { tabs } = settingsNavigation('/settings', true, true)
  assert.deepEqual(tabs.map(tab => tab.id), ['general', 'trafficAccounting', 'subscriptions', 'hwid', 'webhook', 'cleanup', 'theme'])
  for (const tab of tabs) {
    assert.equal(settingsNavigation(tab.url, true, true).activeTab, tab.id)
    assert.equal(settingsNavigation(tab.url + '/', true, true).activeTab, tab.id)
  }
})
