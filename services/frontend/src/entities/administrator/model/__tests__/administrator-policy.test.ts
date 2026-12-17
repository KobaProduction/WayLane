import { describe, expect, test } from 'bun:test'
import { passwordValidation } from '../password-validation'
import { getAdminStatus, resolveAdministratorStatus } from '../status'

describe('administrator policy', () => {
  test('prefers the explicit status and falls back to the legacy disabled flag', () => {
    expect(resolveAdministratorStatus('limited', true)).toBe('limited')
    expect(resolveAdministratorStatus(null, true)).toBe('disabled')
    expect(resolveAdministratorStatus(undefined, false)).toBe('active')
    expect(getAdminStatus({ status: 'limited', is_disabled: true })).toBe('limited')
    expect(getAdminStatus({ is_disabled: true })).toBe('disabled')
    expect(getAdminStatus({})).toBe('active')
  })

  test('uses the existing shared password strength policy', () => {
    expect(passwordValidation.safeParse('ExamplePass22!').success).toBe(true)
    expect(passwordValidation.safeParse('ExamplePass!!').success).toBe(false)
    expect(passwordValidation.safeParse('ExamplePass22').success).toBe(false)
  })
})
