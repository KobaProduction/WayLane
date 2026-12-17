import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateWebhookFields, statusLabel, deviceEventLabel } from './subscription-device-contract'

const settings = { webhook_enabled: false, webhook_url: null }

test('device webhook validates required URL and disallows embedded credentials', () => {
  assert.deepEqual(validateWebhookFields(settings), [])
  assert.ok(validateWebhookFields({ webhook_enabled: true, webhook_url: null }).length > 0)
  assert.deepEqual(validateWebhookFields({ webhook_enabled: true, webhook_url: 'https://example.com/events' }), [])
  assert.ok(validateWebhookFields({ webhook_enabled: false, webhook_url: 'https://user:pw@example.com' }).length > 0)
  assert.ok(validateWebhookFields({ webhook_enabled: false, webhook_url: 'ftp://example.com' }).length > 0)
  assert.ok(validateWebhookFields({ webhook_enabled: false, webhook_url: 'https://example.com/#fragment' }).length > 0)
})

test('event type mapping includes admission denials and delivery status', () => {
  assert.equal(deviceEventLabel('device.added'), 'Устройство добавлено')
  assert.equal(deviceEventLabel('device.limit_reached'), 'Превышен лимит устройств')
  assert.equal(deviceEventLabel('unknown.type'), 'unknown.type')
  assert.equal(statusLabel('exhausted'), 'Попытки исчерпаны')
  assert.equal(statusLabel('failed'), 'Ошибка — ожидает повтора')
})
