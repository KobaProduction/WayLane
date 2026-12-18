import { expect, test } from 'bun:test'
import { keyPermissionState } from './use-api-key-modal'

test('custom key permissions require the exact permitted administrator lookup; valid empty grants stay distinct', () => {
  expect(keyPermissionState(true, true, false, false)).toBe('loading')
  expect(keyPermissionState(true, false, true, false)).toBe('unavailable')
  expect(keyPermissionState(true, false, false, false)).toBe('unavailable')
  expect(keyPermissionState(true, false, false, true)).toBe('ready')
  expect(keyPermissionState(false, false, true, false)).toBe('ready')
})
