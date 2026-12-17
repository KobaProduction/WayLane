import { describe, expect, test } from 'bun:test'
import { createAdminPayload, editAdminPayload, optionalAdminDataLimit } from './admin-modal-payload'

describe('admin modal payload', () => {
  const values = {
    username: 'operator', role_id: 3, status: 'disabled' as const,
    password: '', permission_overrides: { max_users: 0, data_limit_min: null },
  }

  test('keeps status and limit sparse when old admin fields were not changed', () => {
    const payload = editAdminPayload(values, optionalAdminDataLimit(50, true, false), false)
    expect(payload).not.toHaveProperty('data_limit')
    expect(payload).not.toHaveProperty('status')
    expect(payload.password).toBeUndefined()
    expect(payload.permission_overrides).toMatchObject({ max_users: 0, data_limit_min: null })
  })

  test('serializes explicit zero and status on edit, but omits an absent limit on create', () => {
    const edited = editAdminPayload(values, optionalAdminDataLimit(null, true, true), true)
    expect(edited).toMatchObject({ status: 'disabled', data_limit: 0 })
    const created = createAdminPayload(values, 'fixture-only', optionalAdminDataLimit(null, false, false))
    expect(created).not.toHaveProperty('data_limit')
    expect(created).toMatchObject({ username: 'operator', password: 'fixture-only' })
  })
})
