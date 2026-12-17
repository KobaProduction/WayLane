import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hostStatusPayload } from './host-status-payload'

test('status changes send the previous host body without its id and preserve XHTTP and MUX API shapes', () => {
  const host = {
    id: 17,
    remark: 'example',
    is_disabled: false,
    mux_settings: { xray: { enabled: false, concurrency: 0, xudpConcurrency: 0, xudpProxyUDP443: 'reject' } },
    transport_settings: { xhttp_settings: { mode: 'auto', xmux: { hKeepAlivePeriod: 0 } } },
  } as unknown as Parameters<typeof hostStatusPayload>[0]
  const payload = hostStatusPayload(host)
  assert.equal(payload.id, undefined)
  assert.equal(payload.is_disabled, true)
  assert.deepEqual(payload.mux_settings?.xray, {
    enabled: false, concurrency: 0, xudp_concurrency: 0, xudp_proxy_udp_443: 'reject',
  })
  assert.equal(payload.transport_settings?.xhttp_settings?.mode, 'auto')
  assert.deepEqual(payload.transport_settings?.xhttp_settings?.xmux, {
    max_concurrency: undefined, max_connections: undefined, c_max_reuse_times: undefined,
    h_max_reusable_secs: undefined, h_max_request_times: undefined, h_keep_alive_period: 0,
  })
  assert.equal(host.is_disabled, false)
})
