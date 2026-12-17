import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hostFormDefaultValues } from '@/entities/host'
import { hostModalPayload } from './host-modal-payload'

test('WireGuard host saves omit incompatible proxy options and keep explicit WG overrides', () => {
  const values = {
    ...hostFormDefaultValues,
    host: ['proxy.example.test'],
    http_headers: { 'X-Example': 'old' },
    transport_settings: { xhttp_settings: { mode: 'auto' as const } },
    wireguard_overrides: { allowed_ips: ['192.0.2.0/24'], reserved: ' 1,2,3 ', keepalive_seconds: 0 },
  }
  const wg = hostModalPayload(values, true)
  assert.equal(wg.host, undefined)
  assert.equal(wg.http_headers, undefined)
  assert.equal(wg.transport_settings, undefined)
  assert.deepEqual(wg.wireguard_overrides, { allowed_ips: ['192.0.2.0/24'], reserved: '1,2,3', keepalive_seconds: 0 })
  const xray = hostModalPayload(values, false)
  assert.equal(xray.wireguard_overrides, undefined)
  assert.deepEqual(xray.host, ['proxy.example.test'])
  assert.deepEqual(xray.transport_settings, { xhttp_settings: { mode: 'auto' } })
})

test('enabled sing-box fragment numeric delays are saved with milliseconds', () => {
  const values = { ...hostFormDefaultValues, fragment_settings: { sing_box: { fragment: true, fragment_fallback_delay: '42' } } }
  assert.equal(hostModalPayload(values, false).fragment_settings.sing_box.fragment_fallback_delay, '42ms')
})
