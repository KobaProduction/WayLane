import { test } from 'node:test'
import assert from 'node:assert/strict'
import { statusLabel, deviceEventLabel } from './subscription-device-contract'

test('event type mapping includes admission denials and delivery status', () => {
  assert.equal(deviceEventLabel('device.added'), 'Устройство добавлено')
  assert.equal(deviceEventLabel('device.limit_reached'), 'Превышен лимит устройств')
  assert.equal(deviceEventLabel('unknown.type'), 'unknown.type')
  assert.equal(statusLabel('exhausted'), 'Попытки исчерпаны')
  assert.equal(statusLabel('failed'), 'Ошибка — ожидает повтора')
})
