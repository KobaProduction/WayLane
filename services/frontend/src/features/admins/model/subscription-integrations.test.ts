import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateCommercialAccessWebhookFields, validateWebhookFields } from './subscription-integrations'
const settings = { webhook_enabled: false, webhook_url: null }

test('device webhook validates required URL and disallows embedded credentials', () => {
  assert.deepEqual(validateWebhookFields(settings), [])
  assert.ok(validateWebhookFields({ webhook_enabled: true, webhook_url: null }).length > 0)
  assert.deepEqual(validateWebhookFields({ webhook_enabled: true, webhook_url: 'https://example.com/events' }), [])
  assert.ok(validateWebhookFields({ webhook_enabled: false, webhook_url: 'https://user:pw@example.com' }).length > 0)
  assert.ok(validateWebhookFields({ webhook_enabled: false, webhook_url: 'ftp://example.com' }).length > 0)
  assert.ok(validateWebhookFields({ webhook_enabled: false, webhook_url: 'https://example.com/#fragment' }).length > 0)
})


test('payment verification is optional and requires a valid destination when enabled', () => {
  const config = { enabled: false, webhook_url: null, timeout_seconds: 4, allow_private_network: false }
  assert.deepEqual(validateCommercialAccessWebhookFields(config), [])
  assert.equal(validateCommercialAccessWebhookFields({ ...config, enabled: true }).length, 1)
  assert.equal(validateCommercialAccessWebhookFields({ ...config, timeout_seconds: 11 }).length, 1)
})

test('payment and device webhooks distinguish IPv6 literals from internal hostnames', () => {
  for (const [url, approved, valid] of [
    ['https://[2606:4700:4700::1111]/events', false, true],
    ['https://[2606:4700:4700::1111]/events', true, true],
    ['http://[2606:4700:4700::1111]/events', true, false],
    ['https://[fd00::1]/events', false, false],
    ['http://[fd00::1]/events', true, true],
    ['https://[0:0:0:0:0:0:0:1]/events', true, false],
    ['https://[fe80::a]/events', true, false],
    ['https://[ff02::1]/events', true, false],
    ['https://webhook/events', false, false],
  ] as const) {
    const saved = { webhook_url: url, allow_private_network: approved }
    assert.equal(validateWebhookFields({ ...saved, webhook_enabled: true }).length === 0, valid, url)
    assert.equal(validateCommercialAccessWebhookFields({ ...saved, enabled: true, timeout_seconds: 5 }).length === 0, valid, url)
  }
})
