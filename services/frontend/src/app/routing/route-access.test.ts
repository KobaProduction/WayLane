import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AdminDetails } from '@/shared/api/generated'
import { canAccessRoute, firstAllowedRoute } from './route-access'

const operator = (permissions: NonNullable<AdminDetails['role']>['permissions']): AdminDetails =>
  ({ id: 1, status: 'active', role: { is_owner: false, permissions } } as AdminDetails)

test('catalog permission is distinct from editor/create even before the general Nodes guard', () => {
  const reader = operator({ cores: { read: true } })
  assert.equal(firstAllowedRoute(reader), '/core-configurations')
  assert.equal(canAccessRoute(reader, '/nodes/cores'), true)
  assert.equal(canAccessRoute(reader, '/core-configurations'), true)
  assert.equal(canAccessRoute(reader, '/core-configurations/new'), false)
  assert.equal(canAccessRoute(reader, '/nodes/cores/new'), false)
  assert.equal(canAccessRoute(reader, '/nodes/cores/7a742bb9-756f-4efb-950c-2114fb90b1e6'), false)
  assert.equal(canAccessRoute(reader, '/nodes'), false)
})

test('core creation and landing priority retain distinct permissions', () => {
  const editor = operator({ cores: { create: true } })
  assert.equal(firstAllowedRoute(null), '/login')
  assert.equal(firstAllowedRoute(editor), '/settings/theme')
  assert.equal(canAccessRoute(editor, '/nodes/cores/new'), false)
  const writer = operator({ cores: { read: true, create: true, update: true } })
  for (const path of ['/core-configurations/new', '/nodes/cores/new']) {
    assert.equal(canAccessRoute(operator({ cores: { read: true, create: true } }), path), false)
    assert.equal(canAccessRoute(operator({ cores: { update: true, create: true } }), path), false)
    assert.equal(canAccessRoute(writer, path), true)
  }
  assert.equal(canAccessRoute(editor, '/nodes/cores/16'), false)
  assert.equal(canAccessRoute(editor, '/settings/theme'), true)
})

test('unified access, read-only tabs and hosts/groups retain independent permissions', () => {
  const viewPolicy = operator({ settings: { read: true } })
  const editPolicy = operator({ settings: { read: true, update: true } })
  const directory = operator({ groups: { read: true }, hosts: { read: true } })
  const subscriptions = operator({ subscriptions: { read: true } })
  assert.equal(firstAllowedRoute(viewPolicy), '/subscriptions/access/response-policies')
  assert.equal(canAccessRoute(viewPolicy, '/subscriptions/access'), true)
  assert.equal(canAccessRoute(viewPolicy, '/subscriptions/access/webhooks'), true)
  assert.equal(canAccessRoute(viewPolicy, '/subscriptions/access/hwid'), false)
  assert.equal(canAccessRoute(viewPolicy, '/subscriptions/access/notifications'), false)
  assert.equal(canAccessRoute(editPolicy, '/subscriptions/access/hwid'), true)
  assert.equal(canAccessRoute(editPolicy, '/subscriptions/access/notifications'), true)
  assert.equal(canAccessRoute(subscriptions, '/subscriptions/access'), false)
  assert.equal(canAccessRoute(subscriptions, '/subscriptions/hosts'), false)
  assert.equal(canAccessRoute(directory, '/subscriptions/hosts'), true)
  assert.equal(canAccessRoute(directory, '/subscriptions/hosts/balancers'), true)
  assert.equal(canAccessRoute(subscriptions, '/subscriptions/hosts/balancers'), false)
  assert.equal(canAccessRoute(directory, '/subscriptions/groups'), true)
})

test('the statistics shell admits node telemetry operators without giving business access', () => {
  const nodeOperator = operator({ nodes: { read: true, stats: true } })
  const basic = operator({})
  const owner = { ...basic, role: { ...basic.role!, is_owner: true } } as AdminDetails
  assert.equal(firstAllowedRoute(nodeOperator), '/nodes')
  assert.equal(canAccessRoute(nodeOperator, '/nodes'), true)
  assert.equal(canAccessRoute(nodeOperator, '/statistics'), true)
  assert.equal(canAccessRoute(nodeOperator, '/statistics/'), true)
  assert.equal(canAccessRoute(nodeOperator, '/statistics/node-status'), true)
  assert.equal(canAccessRoute(nodeOperator, '/statistics/subscription-traffic'), false)
  assert.equal(canAccessRoute(nodeOperator, '/statistics/node-archive'), false)
  assert.equal(canAccessRoute(nodeOperator, '/statistics/devices'), false)
  assert.equal(canAccessRoute(nodeOperator, '/settings/archive'), false)
  assert.equal(canAccessRoute(owner, '/settings/archive'), true)
  assert.equal(canAccessRoute(owner, '/statistics/subscription-archive'), true)
  assert.equal(canAccessRoute(owner, '/statistics'), true)
  assert.equal(canAccessRoute(null, '/statistics'), false)
})

test('editing a core is not permission to review an MCP proposal', () => {
  const editor = operator({ cores: { read: true, update: true } })
  const owner = { ...editor, role: { ...editor.role!, is_owner: true } }
  assert.equal(canAccessRoute(editor, '/nodes/cores/approvals'), false)
  assert.equal(canAccessRoute(owner, '/nodes/cores/approvals'), true)
  assert.equal(canAccessRoute(owner, '/core-configurations/approvals'), true)
})
