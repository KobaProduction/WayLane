import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AdminDetails } from '@/shared/api/generated'
import { commandCreation, commandNavigation, createRoutes, searchValue } from './command-model'

test('search aliases do not change targets or privilege checks', () => {
  const limited = { status: 'active', role: { is_owner: false, permissions: {
    subscriptions: { read: true }, hosts: { create: true },
  } } } as AdminDetails
  assert.deepEqual(commandNavigation(limited).map(item => item.url), ['/subscriptions'])
  assert.deepEqual(commandCreation(limited).map(item => createRoutes[item.target]), ['/subscriptions/hosts'])
  assert.equal(searchValue('Host', undefined, 'hostsDialog.addHost', '/hosts'), 'Host hostsDialog addHost hosts')
})

test('the palette separates owner-only traffic statistics from operational telemetry', () => {
  const operator = { status: 'active', role: { is_owner: false, permissions: {
    nodes: { logs: true, stats: true },
  } } } as AdminDetails
  assert.deepEqual(commandNavigation(operator).map(item => item.url), ['/nodes/logs'])
  const owner = { ...operator, role: { ...operator.role, is_owner: true } } as AdminDetails
  assert.ok(commandNavigation(owner).some(item => item.url === '/statistics'))
})
