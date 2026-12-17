import { describe, expect, test } from 'bun:test'
import type { AdminDetails } from '@/shared/api/generated'
import { canReadResourcePage, hasPermission, hasScopeAll } from '../permissions'

type FixturePermissions = Record<string, Record<string, boolean | { scope: number }>>
const fixture = (permissions: FixturePermissions, options: { owner?: boolean; limited?: boolean; blocked?: boolean } = {}) => ({
  status: options.limited ? 'limited' : 'active',
  role: { is_owner: options.owner ?? false, permissions, disabled_when_limited: options.blocked ?? false },
}) as unknown as AdminDetails

describe('administrator permissions', () => {
  test('simple lookup permissions do not authorize a full page', () => {
    const admin = fixture({ admins: { read_simple: true } })
    expect(hasPermission(admin, 'admins', 'read_simple')).toBe(true)
    expect(canReadResourcePage(admin, 'admins')).toBe(false)
  })

  test('limited admins cannot write; role can also turn off reads', () => {
    const policy = { admins: { read: true, update: true } }
    const limited = fixture(policy, { limited: true })
    expect(hasPermission(limited, 'admins', 'read')).toBe(true)
    expect(hasPermission(limited, 'admins', 'update')).toBe(false)
    expect(hasPermission(fixture(policy, { limited: true, blocked: true }), 'admins', 'read')).toBe(false)
  })

  test('only all-scoped or boolean true grants read-all, except owner', () => {
    for (const scope of [0, 1, 2]) {
      const admin = fixture({ subscriptions: { read: { scope } } })
      expect(hasPermission(admin, 'subscriptions', 'read')).toBe(scope > 0)
      expect(hasScopeAll(admin, 'subscriptions', 'read')).toBe(scope === 2)
    }
    expect(hasScopeAll(fixture({}, { owner: true }), 'subscriptions', 'read')).toBe(true)
    expect(hasScopeAll(null, 'subscriptions', 'read')).toBe(false)
  })
})
