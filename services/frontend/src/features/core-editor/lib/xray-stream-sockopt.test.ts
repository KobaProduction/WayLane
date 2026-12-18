import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Inbound } from '@waylane/xray-config-kit'
import { pruneSockoptObject, replaceInboundSockopt } from './xray-stream-sockopt'

test('Xray socket options keep explicit false and zero and reject only empty values', () => {
  const options = { mark: 0, tcpFastOpen: false, customSockopt: [], tcpWindowClamp: Number.NaN, happyEyeballs: { tryDelayMs: 0, prioritizeIPv6: false, interleave: Number.POSITIVE_INFINITY } }
  assert.deepEqual(pruneSockoptObject(options), { mark: 0, tcpFastOpen: false, happyEyeballs: { tryDelayMs: 0, prioritizeIPv6: false } })
})

test('removing inbound socket options preserves unrelated stream metadata without mutating the draft', () => {
  const original = { protocol: 'vless', streamAdvanced: { finalmask: { udp: [] }, sockopt: { mark: 10 } } } as unknown as Inbound
  const next = replaceInboundSockopt(original, { mark: undefined })
  assert.deepEqual(next, { protocol: 'vless', streamAdvanced: { finalmask: { udp: [] } } })
  assert.deepEqual((original as Record<string, unknown>).streamAdvanced, { finalmask: { udp: [] }, sockopt: { mark: 10 } })
})
