import { describe, expect, it } from 'bun:test'
import { normalizeCustomVariableKey, previewVariableValue } from './variable-preview'

describe('subscription template variable preview', () => {
  it('normalizes braces and characters to the server key spelling', () => {
    expect(normalizeCustomVariableKey('  {device-name}  ')).toBe('DEVICE_NAME')
  })

  it('uses the supplied sample dictionary and labels unknown placeholders', () => {
    expect(previewVariableValue('Profile {LABEL}: {MISSING} · {COUNT}', { LABEL: 'Test', COUNT: 0 }))
      .toBe('Profile Test: <missing> · 0')
  })
})
