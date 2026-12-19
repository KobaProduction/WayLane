import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AdminDetails } from '@/shared/api/generated'
import { activeNavigationChild, navigationTrail } from './navigation-state'
import { sidebarNavigation } from './sidebar-navigation'

const owner = { status: 'active', role: { is_owner: true, permissions: {} } } as AdminDetails
const member = { status: 'active', role: { is_owner: false, permissions: { client_templates: { read: true } } } } as AdminDetails

test('one current destination handles a nested detail or the catalog URL', () => {
  const items = sidebarNavigation(owner).navMain
  const detail = navigationTrail('/nodes/registry/fixture/', items)
  assert.equal(detail?.section.title, 'nodes.infrastructure.title')
  assert.equal(detail?.page.url, '/nodes')
  assert.equal(navigationTrail('/subscriptions/hosts/balancers', items)?.page.url, '/subscriptions/hosts')
  assert.equal(navigationTrail('/nodes/registry-other', items), null)
  const children = detail?.section.items ?? []
  assert.equal(activeNavigationChild('/nodes/registries', children)?.url, '/nodes/registries')
})

test('breadcrumbs derive context only from destinations visible to this role', () => {
  const items = sidebarNavigation(member).navMain
  assert.equal(navigationTrail('/templates/client', items)?.page.url, '/templates/client')
  assert.equal(navigationTrail('/templates/subscriptions', items), null)
  assert.equal(navigationTrail('/nodes/registry/fixture', items), null)
})
