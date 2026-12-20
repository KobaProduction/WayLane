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
  assert.deepEqual(links(catalog, 'nodes.infrastructure.title'), ['/core-configurations', '/nodes/presets', '/tls-presets'])
  assert.deepEqual(links(catalog, 'settings.title'), ['/settings/general', '/settings/theme'])
})

test('host and group catalogs live under subscriptions without granting access to the subscription list', () => {
  const directory = member({ groups: { read: true }, hosts: { read: true } })
  assert.deepEqual(links(directory, 'subscriptions'), ['/subscriptions/groups', '/subscriptions/hosts'])
})

test('subscription statistics is owner-only; operational nodes and telemetry keep separate grants and symbols', () => {
  const technical = member({ nodes: { read: true, logs: true, stats: true } })
  const menu = sidebarNavigation(technical).navMain
  assert.deepEqual(menu.find(item => item.url === '/statistics')?.items?.map(item => item.url), ['/statistics/node-status'])
  const infrastructure = menu.find(item => item.title === 'nodes.infrastructure.title')?.items ?? []
  const nodes = infrastructure.find(item => item.url === '/nodes')
  const logs = infrastructure.find(item => item.url === '/nodes/logs')
  assert.equal(nodes?.title, 'nodes.directoryTitle')
  assert.equal(logs?.title, 'nodes.logs.title')
  assert.deepEqual(infrastructure.slice(0, 2).map(item => item.url), ['/nodes', '/nodes/logs'])
  assert.notEqual(nodes?.icon, logs?.icon)
  const owner = { ...technical, role: { ...technical.role, is_owner: true } } as AdminDetails
  assert.equal(sidebarNavigation(owner).navMain.find(item => item.url === '/statistics')?.items?.length, 5)
  assert.ok(links(owner, 'settings.title')?.includes('/settings/archive'))
  assert.ok(!links(technical, 'settings.title')?.includes('/settings/archive'))
})

test('every operator gets one localized source link; community access is unchanged', () => {
  const visitor = member({})
  const owner = { ...visitor, role: { ...visitor.role, is_owner: true } } as AdminDetails
  assert.deepEqual(sidebarNavigation(visitor).support.map(item => item.title), ['navigationUX.projectSource'])
  assert.deepEqual(sidebarNavigation(owner).support.map(item => item.title), ['documentation', 'discussionGroup', 'navigationUX.projectSource'])
})
