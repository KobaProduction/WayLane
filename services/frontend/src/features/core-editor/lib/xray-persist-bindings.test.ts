import { describe, expect, test } from 'bun:test'
import { bindingReadiness, verifiedBindings } from './xray-persist-bindings'

describe('Xray managed bindings', () => {
  const ready = { isPending: false, isFetching: false, isError: false, data: [] }
  test('an unresolved or malformed binding response is not a clean Xray validation', () => {
    expect(bindingReadiness(7, { ...ready, isPending: true, data: undefined })).toBe('checking')
    expect(bindingReadiness(7, { ...ready, isFetching: true })).toBe('checking')
    expect(bindingReadiness(7, { ...ready, isError: true })).toBe('unavailable')
    expect(bindingReadiness(7, { ...ready, data: {} })).toBe('unavailable')
    expect(bindingReadiness(7, ready)).toBe('ready')
    expect(bindingReadiness(null, { ...ready, isPending: true, data: undefined })).toBe('ready')
  })

  test('only matching well-formed server bindings participate in managed validation', () => {
    const binding = { core_id: 7, preset_id: 'p-1', kind: 'reality', inbound_tag: 'listener' }
    expect(verifiedBindings([binding, { ...binding, core_id: 8 }, { ...binding, kind: 'unknown' }], 7))
      .toEqual([{ preset_id: 'p-1', kind: 'reality', inbound_tag: 'listener' }])
    expect(verifiedBindings([binding], null)).toEqual([])
  })
})
