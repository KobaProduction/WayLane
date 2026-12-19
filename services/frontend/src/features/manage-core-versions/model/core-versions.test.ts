import { expect, test } from 'bun:test'
import { parseXrayRuntime } from '../api/xray-release-install-contract'
import { publishedCoreChannels, visibleCoreRelease, type CoreVersionOption } from './core-versions'

const versions: readonly CoreVersionOption[] = [
  { id: 'preview', tag: 'v1.5', version: '1.5', channel: 'prerelease', selectable: true },
  { id: 'stable', tag: 'v1.4', version: '1.4', channel: 'stable', selectable: true },
  { id: 'blocked-stable', tag: 'v1.3', version: '1.3', channel: 'stable', selectable: false },
]

test('only offers actual official channels, never treating a prerelease as a nightly', () => {
  expect(publishedCoreChannels(versions)).toEqual(['stable', 'prerelease'])
  const view = visibleCoreRelease(versions, 'nightly', '')
  expect(view.channel).toBe('stable')
  expect(view.options.map(row => row.id)).toEqual(['stable', 'blocked-stable'])
  expect(view.selection).toBeNull()
})

test('filters versions and does not retain an actionable selection across channels or eligibility changes', () => {
  expect(visibleCoreRelease(versions, 'stable', 'preview').selection).toBeNull()
  expect(visibleCoreRelease(versions, 'stable', 'blocked-stable').selection).toBeNull()
  expect(visibleCoreRelease(versions, 'prerelease', 'preview').selection?.id).toBe('preview')
  expect(visibleCoreRelease([], 'stable', 'stable').selection).toBeNull()
})

test('retains the assigned Xray configuration ID without inventing it on legacy or invalid metadata', () => {
  const runtime = { configured: true, generation: 1, applied_generation: 1, runtime_status: 'running' }
  expect(parseXrayRuntime({ ...runtime, source_core_id: 7 })?.source_core_id).toBe(7)
  expect(parseXrayRuntime({ ...runtime, source_core_id: null })?.source_core_id).toBeNull()
  expect(parseXrayRuntime({ ...runtime, source_core_id: '7' })?.source_core_id).toBeUndefined()
  expect(parseXrayRuntime(runtime)?.source_core_id).toBeUndefined()
})
