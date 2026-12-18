import { expect, test } from 'bun:test'
import { generalSettingsPatch } from './form'

test('saving one field never resends another stored setting or a loading fallback', () => {
  const values = { default_method: 'chacha20-ietf-poly1305', on_hold_timeout_action: 'disable' } as const
  expect(generalSettingsPatch(values, { on_hold_timeout_action: true })).toEqual({ on_hold_timeout_action: 'disable' })
  expect(generalSettingsPatch(values, {})).toEqual({})
})
