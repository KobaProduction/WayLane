import { describe, expect, test } from 'bun:test'
import { PERMISSION_GROUPS, limitRolePermissionsToAllowed, sanitizeRolePermissions } from '../admin-role-form'

describe('subscription access synchronization permission', () => {
  test('is editable and survives form serialization', () => {
    expect(PERMISSION_GROUPS.flatMap(group => group.actions)).toContainEqual({
      resource: 'subscriptions', action: 'set_entitlement', scoped: true,
    })
    expect(sanitizeRolePermissions({ subscriptions: { set_entitlement: true } })).toEqual({
      subscriptions: { set_entitlement: true },
    })
    expect(sanitizeRolePermissions({ subscriptions: { set_entitlement: { scope: 1 } } })).toEqual({
      subscriptions: { set_entitlement: { scope: 1 } },
    })
  })

  test('cannot grant a service key broader access than its administrator', () => {
    const requested = { subscriptions: { set_entitlement: { scope: 2 as const } } }
    expect(limitRolePermissionsToAllowed(requested, { subscriptions: { set_entitlement: { scope: 1 } } })).toEqual({
      subscriptions: { set_entitlement: { scope: 1 } },
    })
    expect(limitRolePermissionsToAllowed(requested, {})).toEqual({})
  })
})
