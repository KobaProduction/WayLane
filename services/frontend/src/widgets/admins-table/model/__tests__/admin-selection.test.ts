import { expect, test } from 'bun:test'
import type { AdminDetails } from '@/entities/administrator'
import { adminSelectedIds } from '../admin-selection'

function row(id: number, username: string, status = 'active', owner = false): AdminDetails {
  return { id, username, status, role: { is_owner: owner } } as AdminDetails
}

test('admin action targets are page scoped, stable IDs, and exclude own/owner accounts', () => {
  const selected = [8, 2, 1, 3, 5]
  expect(adminSelectedIds([row(1, 'other'), row(2, 'renamed', 'disabled'), row(3, 'self'), row(5, 'owner', 'active', true)], selected, 'self'))
    .toEqual({ delete: [1, 2], reset: [1, 2], disable: [1], enable: [2] })
  expect(adminSelectedIds([row(9, 'first')], selected, 'self').delete).toEqual([])
})
