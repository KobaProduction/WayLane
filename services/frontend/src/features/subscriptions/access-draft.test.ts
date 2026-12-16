import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changedFields, editorSnapshot } from './access-draft'
import type { SubscriptionAccessSnapshot } from './subscription-access-contract'

test('migration preserves priority, matching and a reversible independent snapshot', () => {
  const original: SubscriptionAccessSnapshot = {
    etag: 'v1',
    hwid: { enabled: true },
    config: {
      rules: [
        { pattern: '^Clash', target: 'clash' },
        { pattern: '^.*', target: 'links_base64', response_headers: { 'X-Mode': '1' } },
      ],
      device_events: { webhook_enabled: false, webhook_url: null },
      commercial_access_webhook: { enabled: false, webhook_url: null, timeout_seconds: 4, allow_private_network: false },
      response_policy: { rules: [], notices: { device_limit: { en: { title: 'Stop', lines: ['Full'] }, ru: { title: 'Лимит', lines: ['Мест нет'] } } } },
    },
  }
  const backup = JSON.stringify(original)
  const migrated = editorSnapshot(original)
  assert.deepEqual(
    migrated.config.rules.map(r => r.target),
    ['clash', 'links_base64', 'links_base64'],
  )
  assert.equal(migrated.config.rules[1].name, 'Happ')
  assert.deepEqual(migrated.config.rules[1].response_headers, { 'X-Mode': '1' })
  assert.deepEqual(migrated.config.response_policy.presets?.device_limit.translations.ru?.lines, ['Мест нет'])
  assert.deepEqual(editorSnapshot(migrated), migrated)
  migrated.hwid.enabled = false
  assert.deepEqual(changedFields(original.hwid, migrated.hwid), ['enabled'])
  assert.deepEqual(JSON.parse(backup), original)
})
