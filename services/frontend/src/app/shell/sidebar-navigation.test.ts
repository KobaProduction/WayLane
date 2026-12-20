import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AdminDetails } from '@/shared/api/generated'
import { sidebarNavigation } from './sidebar-navigation'

const member = (permissions: NonNullable<AdminDetails['role']>['permissions']): AdminDetails =>
  ({ id: 1, status: 'active', role: { is_owner: false, permissions } } as AdminDetails)
const links = (admin: AdminDetails | null, root: string) =>
  sidebarNavigation(admin).navMain.find(item => item.title === root)?.items?.map(item => item.url)

test('restricted menu exposes theme but no administration or infra by default', () => {
  assert.deepEqual(sidebarNavigation(null).navMain.map(item => item.url), ['/settings'])
  assert.deepEqual(links(null, 'settings.title'), ['/settings/theme'])
})

test('infrastructure, settings policy and subscription permissions remain independent', () => {
  const operator = member({ nodes: { read: true }, settings: { read: true } })
  assert.deepEqual(links(operator, 'nodes.infrastructure.title'), ['/nodes', '/nodes/tokens', '/nodes/registries'])
  assert.deepEqual(links(operator, 'subscriptions'), ['/subscriptions/access'])
  assert.deepEqual(links(operator, 'settings.title'), ['/settings/theme'])
  const catalog = member({ cores: { read: true }, settings: { read_general: true, update: true } })
  assert.deepEqual(links(catalog, 'nodes.infrastructure.title'), ['/core-configurations'])
  assert.deepEqual(links(catalog, 'settings.title'), ['/settings/general', '/settings/theme'])
})

test('TLS settings follow certificate management access, independent of general settings', () => {
  assert.deepEqual(links(member({ cores: { read: true, update: true } }), 'settings.title'), ['/settings/tls', '/settings/theme'])
  assert.ok(!links(member({ settings: { read: true, update: true } }), 'settings.title')?.includes('/settings/tls'))
})

test('host and group catalogs live under subscriptions without granting access to the subscription list', () => {
  const directory = member({ groups: { read: true }, hosts: { read: true } })
  assert.deepEqual(links(directory, 'subscriptions'), ['/subscriptions/groups', '/subscriptions/hosts'])
})

test('operators open core logs inside nodes and only owners see subscription statistics', () => {
  const technical = member({ nodes: { read: true, logs: true, stats: true } })
  const menu = sidebarNavigation(technical).navMain
  assert.deepEqual(menu.find(item => item.url === '/statistics')?.items?.map(item => item.url), ['/statistics/node-status'])
  const infrastructure = menu.find(item => item.title === 'nodes.infrastructure.title')?.items ?? []
  const nodes = infrastructure.find(item => item.url === '/nodes')
  assert.equal(nodes?.title, 'nodes.directoryTitle')
  assert.ok(nodes?.matchPaths?.includes('/nodes/logs'))
  assert.ok(!infrastructure.some(item => item.url === '/nodes/logs' || item.title === 'nodes.logs.title'))
  const owner = { ...technical, role: { ...technical.role, is_owner: true } } as AdminDetails
  assert.equal(sidebarNavigation(owner).navMain.find(item => item.url === '/statistics')?.items?.length, 5)
  assert.ok(links(owner, 'settings.title')?.includes('/settings/archive'))
  assert.ok(!links(technical, 'settings.title')?.includes('/settings/archive'))
})

test('logs-only operators enter through Nodes without a directory grant', () => {
  const admin = member({ nodes: { logs: true } })
  const items = sidebarNavigation(admin).navMain.find(item => item.title === 'nodes.infrastructure.title')?.items
  assert.deepEqual(items?.map(item => [item.title, item.url]), [['nodes.directoryTitle', '/nodes/logs']])
})

test('every operator gets one localized source link; community access is unchanged', () => {
  const visitor = member({})
  const owner = { ...visitor, role: { ...visitor.role, is_owner: true } } as AdminDetails
  assert.deepEqual(sidebarNavigation(visitor).support.map(item => item.title), ['navigationUX.projectSource'])
  assert.deepEqual(sidebarNavigation(owner).support.map(item => item.title), ['documentation', 'discussionGroup', 'navigationUX.projectSource'])
})
