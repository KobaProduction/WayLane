import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hostFormDefaultValues } from './host-form'
import { hostToForm, hostToPayload, hostsInOrder } from './host-payload'

test('new hosts follow the existing maximum; edits preserve explicit zero priority', () => {
  const existing = [{ ...hostFormDefaultValues, priority: 12 }] as unknown as Parameters<typeof hostToForm>[0][]
  assert.equal(hostToPayload(hostFormDefaultValues, undefined, false).priority, 0)
  assert.equal(hostToPayload(hostFormDefaultValues, existing, false).priority, 13)
  assert.equal(hostToPayload(hostFormDefaultValues, existing, true).priority, 0)
  assert.deepEqual(hostsInOrder([...existing, ...existing]).map(item => item.priority), [0, 1])
  assert.equal(existing[0].priority, 12)
})

test('host payload preserves protocol-specific ECH values without manufacturing optional blocks', () => {
  const payload = hostToPayload({ ...hostFormDefaultValues, mihomo_ech_config: 'sample' }, [], true)
  assert.equal(payload.ech?.mihomo?.config, 'sample')
  assert.equal(payload.ech?.xray, undefined)
  assert.equal(payload.ech?.sing_box, undefined)
  assert.equal(hostToPayload(hostFormDefaultValues, [], true).ech, undefined)
})

test('editing and ordering retain distinct MASQUE, XHTTP and multiplex shapes', () => {
  const xmux = { maxConcurrency: '8-16', hKeepAlivePeriod: 0 }
  const fixture = {
    ...hostFormDefaultValues,
    address: 'example.test',
    transport_settings: {
      masque_settings: { remote_dns: null, xmux },
      xhttp_settings: { no_grpc_header: null, x_padding_obfs_mode: false, xmux },
    },
    mux_settings: { sing_box: { padding: null }, clash: { statistic: null, only_tcp: false } },
  } as unknown as Parameters<typeof hostToForm>[0]
  const draft = hostToForm(fixture)
  const [ordered] = hostsInOrder([fixture])
  assert.deepEqual(draft.address, ['example.test'])
  assert.deepEqual(draft.transport_settings?.masque_settings?.remote_dns, [])
  assert.equal(draft.transport_settings?.xhttp_settings?.xmux?.max_concurrency, '8-16')
  assert.equal(draft.transport_settings?.xhttp_settings?.xmux?.h_keep_alive_period, 0)
  assert.equal(draft.transport_settings?.xhttp_settings?.no_grpc_header, undefined)
  assert.equal(draft.transport_settings?.xhttp_settings?.x_padding_obfs_mode, false)
  assert.equal(draft.mux_settings?.sing_box?.padding, null)
  assert.equal(ordered.transport_settings?.xhttp_settings?.xmux, xmux)
  assert.equal(ordered.transport_settings?.masque_settings?.xmux, xmux)
  assert.equal(ordered.mux_settings?.sing_box?.padding, undefined)
  assert.equal(ordered.mux_settings?.clash?.only_tcp, false)
})
