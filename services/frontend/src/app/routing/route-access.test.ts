import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AdminDetails } from '@/shared/api/generated'
import { canAccessRoute, firstAllowedRoute } from './route-access'

const operator = (permissions: NonNullable<AdminDetails['role']>['permissions']): AdminDetails =>
  ({ id: 1, status: 'active', role: { is_owner: false, permissions } } as AdminDetails)

test('catalog permission is distinct from editor/create even before the general Nodes guard', () => {
  const reader = operator({ cores: { read: true } })
  assert.equal(firstAllowedRoute(reader), '/nodes/cores')
  assert.equal(canAccessRoute(reader, '/nodes/cores'), true)
  assert.equal(canAccessRoute(reader, '/nodes/cores/new'), false)
  assert.equal(canAccessRoute(reader, '/nodes/cores/7a742bb9-756f-4efb-950c-2114fb90b1e6'), false)
  assert.equal(canAccessRoute(reader, '/nodes'), false)
})

test('template index, nested tab, new route, and landing priority retain distinct permissions', () => {
  const editor = operator({ client_templates: { read: true }, cores: { create: true } })
  assert.equal(firstAllowedRoute(null), '/login')
  assert.equal(firstAllowedRoute(editor), '/templates/client')
  assert.equal(canAccessRoute(editor, '/templates'), true)
  assert.equal(canAccessRoute(editor, '/templates/client'), true)
  assert.equal(canAccessRoute(editor, '/templates/subscriptions'), false)
  assert.equal(canAccessRoute(editor, '/nodes/cores/new'), true)
  assert.equal(canAccessRoute(editor, '/nodes/cores/16'), false)
  assert.equal(canAccessRoute(editor, '/settings/theme'), true)
})
