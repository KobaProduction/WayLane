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
  assert.deepEqual(links(catalog, 'nodes.infrastructure.title'), ['/nodes/cores', '/nodes/presets', '/nodes/wireguard', '/tls-presets'])
  assert.deepEqual(links(catalog, 'settings.title'), ['/settings/general', '/settings/theme'])
})

test('host and group catalogs live under subscriptions without granting access to the subscription list', () => {
  const directory = member({ groups: { read: true }, hosts: { read: true } })
  assert.deepEqual(links(directory, 'subscriptions'), ['/subscriptions/groups', '/subscriptions/hosts'])
})
