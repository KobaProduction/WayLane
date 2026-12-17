import { describe, expect, test } from 'bun:test'
import { countEnabledPermissions } from '../permissions'

describe('role permission counts in lists and editor', () => {
  test('clearing a group leaves disabled keys but no enabled permissions', () => {
    expect(countEnabledPermissions({ admins: { create: false }, subscriptions: { read: { scope: 0 } } })).toBe(0)
    expect(countEnabledPermissions(null)).toBe(0)
  })

  test('counts boolean grants and own/all scopes once each, without altering the map', () => {
    const permissions = {
      admins: { read: true, update: false },
      subscriptions: { read: { scope: 1 }, update: { scope: 2 }, delete: { scope: '0' } },
    }
    expect(countEnabledPermissions(permissions)).toBe(3)
    expect(permissions.admins.update).toBe(false)
    expect(permissions.subscriptions.delete).toEqual({ scope: '0' })
  })
})
