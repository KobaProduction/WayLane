import { expect, test } from 'bun:test'
import { nodeResourceSnapshot } from './node-resource-snapshot'

test('absent CPU and RAM in the last report do not become zero measurements', () => {
  expect(nodeResourceSnapshot({})).toEqual({ cpuCores: null, memoryAvailable: null, memoryTotal: null, receivedAt: null })
  expect(nodeResourceSnapshot({ cpu_logical_count: 0, memory_total_bytes: 0, memory_available_bytes: 0 }))
    .toEqual({ cpuCores: null, memoryAvailable: null, memoryTotal: null, receivedAt: null })
})

test('zero available RAM is a valid explicit report, but impossible and missing values stay unknown', () => {
  expect(nodeResourceSnapshot({ cpu_logical_count: 4, memory_total_bytes: 4096, memory_available_bytes: 0 }))
    .toEqual({ cpuCores: 4, memoryAvailable: 0, memoryTotal: 4096, receivedAt: null })
  expect(nodeResourceSnapshot({ cpu_logical_count: NaN, memory_total_bytes: 4096, memory_available_bytes: 8192 }))
    .toEqual({ cpuCores: null, memoryAvailable: null, memoryTotal: 4096, receivedAt: null })
})

test('machine receipt time is independently parsed, never guessed from a node heartbeat', () => {
  const reading = { cpu_logical_count: 2, last_seen_at: '2026-12-18T13:03:00Z' }
  expect(nodeResourceSnapshot(reading).receivedAt).toBeNull()
  expect(nodeResourceSnapshot({ ...reading, machine_metrics_received_at: '2026-12-18T16:00:00+03:00' }).receivedAt)
    .toBe(Date.parse('2026-12-18T13:00:00Z'))
  for (const invalid of ['bad-clock', '2026-12-18T13:00:00', null]) {
    expect(nodeResourceSnapshot({ ...reading, machine_metrics_received_at: invalid }).receivedAt).toBeNull()
  }
})
