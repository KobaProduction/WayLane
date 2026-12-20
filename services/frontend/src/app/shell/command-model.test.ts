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
  assert.deepEqual(commandNavigation(operator).map(item => item.url), ['/statistics/node-status', '/nodes/logs'])
  const owner = { ...operator, role: { ...operator.role, is_owner: true } } as AdminDetails
  assert.deepEqual(commandNavigation(owner).filter(item => item.url === '/nodes/logs').map(item => item.title), ['nodes.logs.title'])
  assert.ok(commandNavigation(owner).some(item => item.url === '/statistics/subscription-traffic'))
  assert.ok(commandNavigation(owner).some(item => item.url === '/nodes/connections'))
})

test('the palette inherits scoped sidebar destinations with their section labels, without aliases', () => {
  const scoped = { status: 'active', role: { is_owner: false, permissions: {
    nodes: { read: true }, settings: { read_general: true, update: true },
  } } } as AdminDetails
  const commands = commandNavigation(scoped)
  assert.deepEqual(commands.map(item => item.url), ['/nodes', '/nodes/tokens', '/nodes/registries', '/settings/general'])
})

test('preset and certificate shortcuts are scoped to the core catalog', () => {
  const operator = { status: 'active', role: { is_owner: false, permissions: { cores: { read: true } } } } as AdminDetails
  const links = commandNavigation(operator).filter(item => item.sectionTitle === 'coreConfigurations.title')
  assert.deepEqual(links.map(item => item.url), ['/nodes/presets', '/tls-presets'])
})
