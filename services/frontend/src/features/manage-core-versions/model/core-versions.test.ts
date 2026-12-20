import { expect, test } from 'bun:test'
import { parseXrayRuntime } from '../api/xray-release-install-contract'

test('retains the assigned Xray configuration ID without inventing it on legacy or invalid metadata', () => {
  const runtime = { configured: true, generation: 1, applied_generation: 1, runtime_status: 'running' }
  expect(parseXrayRuntime({ ...runtime, source_core_id: 7 })?.source_core_id).toBe(7)
  expect(parseXrayRuntime({ ...runtime, source_core_id: null })?.source_core_id).toBeNull()
  expect(parseXrayRuntime({ ...runtime, source_core_id: '7' })?.source_core_id).toBeUndefined()
  expect(parseXrayRuntime(runtime)?.source_core_id).toBeUndefined()
})
