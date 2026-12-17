import { describe, expect, test } from 'bun:test'
import { ownerSetupDefaults, ownerSetupSchema } from './owner-setup'

describe('owner setup validation', () => {
  test('separates promote from password changes and clears all prior credentials on mode switch', () => {
    const upgrade = { ...ownerSetupDefaults('upgrade'), key: 'local-fixture-key', username: 'operator' }
    expect(ownerSetupSchema.safeParse(upgrade).success).toBe(true)
    expect(ownerSetupSchema.safeParse({ ...upgrade, username: ' ' }).success).toBe(false)
    expect(ownerSetupDefaults('reset')).toEqual({
      mode: 'reset', key: '', username: '', password: '', passwordConfirm: '', deleteConfirm: '',
    })
  })

  test('only exact DELETE and nonempty key validate for removal', () => {
    const values = { ...ownerSetupDefaults('delete'), key: 'local-fixture-key' }
    expect(ownerSetupSchema.safeParse({ ...values, deleteConfirm: 'delete' }).success).toBe(false)
    expect(ownerSetupSchema.safeParse({ ...values, deleteConfirm: 'DELETE', key: '' }).success).toBe(false)
    expect(ownerSetupSchema.safeParse({ ...values, deleteConfirm: 'DELETE' }).success).toBe(true)
  })

  test('create and reset enforce the same password-strength and confirmation rules', () => {
    for (const mode of ['create', 'reset'] as const) {
      const values = { ...ownerSetupDefaults(mode), key: 'local-fixture-key', username: 'operator', password: 'ExamplePass22!' }
      expect(ownerSetupSchema.safeParse(values).success).toBe(false)
      expect(ownerSetupSchema.safeParse({ ...values, passwordConfirm: values.password }).success).toBe(true)
      expect(ownerSetupSchema.safeParse({ ...values, password: 'weak', passwordConfirm: 'weak' }).success).toBe(false)
    }
  })
})
