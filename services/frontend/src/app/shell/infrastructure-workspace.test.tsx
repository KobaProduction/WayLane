import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { invitationLifetime } from '@/features/manage-node-tokens'
import { navigationItemActive } from './nav-main'
import { canAccessRoute } from '../routing/route-access'
import type { AdminDetails } from '@/shared/api/generated'

test('infrastructure navigation differentiates runtime from saved configurations', () => {
  const servers = { url: '/nodes', matchPaths: ['/nodes/registry'] }
  const configs = { url: '/core-configurations', matchPrefix: true }
  assert.equal(navigationItemActive('/nodes', servers), true)
  assert.equal(navigationItemActive('/nodes/registry/test', servers), true)
  assert.equal(navigationItemActive('/nodes/registries', servers), false)
  assert.equal(navigationItemActive('/core-configurations/17', servers), false)
  assert.equal(navigationItemActive('/core-configurations/17', configs), true)
  assert.equal(navigationItemActive('/core-configurations-other', configs), false)
})

test('registration and registry pages preserve independent API permissions', () => {
  const role = (resource: string) => ({ status: 'active', role: { is_owner: false,
    permissions: { [resource]: { read: true } } } }) as unknown as AdminDetails
  assert.equal(canAccessRoute(role('nodes'), '/nodes/tokens'), true)
  assert.equal(canAccessRoute(role('nodes'), '/nodes/registries'), true)
  assert.equal(canAccessRoute(role('cores'), '/nodes/registries'), false)
  assert.equal(canAccessRoute(role('cores'), '/nodes/presets'), true)
  assert.equal(canAccessRoute(role('cores'), '/nodes/cores'), true)
  assert.equal(canAccessRoute(role('cores'), '/nodes/cores/73213a45-2195-457c-adea-deead27c02b4'), false)
  assert.equal(canAccessRoute(role('nodes'), '/nodes/presets'), false)
  assert.equal(canAccessRoute(role('cores'), '/tls-presets'), true)
  assert.equal(canAccessRoute(role('cores'), '/settings/tls'), false)
  assert.equal(canAccessRoute(role('settings'), '/settings/tls'), false)
  const editor = { status: 'active', role: { is_owner: false, permissions: { cores: { read: true, update: true } } } } as AdminDetails
  assert.equal(canAccessRoute(editor, '/settings/tls'), true)
})

test('new invitations use null for no expiry; modifying invitations uses zero', () => {
  assert.equal(invitationLifetime('0', true), null)
  assert.equal(invitationLifetime('0'), 0)
  assert.equal(invitationLifetime('168'), 168)
})

test('separate resource owners have separate API reads and no native confirmation', () => {
  const invitations = readFileSync('src/features/manage-node-tokens/ui/node-tokens-panel.tsx', 'utf8')
  const registries = readFileSync('src/features/manage-node-registries/ui/shared-registry-panel.tsx', 'utf8')
  assert.ok(invitations.includes('/api/node-registry/discovery-tokens'))
  assert.ok(!invitations.includes('/tokens/ghcr'))
  assert.ok(registries.includes('/api/node-registry/tokens/ghcr'))
  assert.ok(!registries.includes('/discovery-tokens'))
  assert.ok(!(invitations + registries).includes('window.confirm('))
  const keys = Object.keys(JSON.parse(readFileSync('public/statics/locales/ru.json', 'utf8')).nodes.infrastructure).sort()
  for (const lang of ['en', 'fa', 'zh']) assert.deepEqual(Object.keys(JSON.parse(readFileSync('public/statics/locales/' + lang + '.json', 'utf8')).nodes.infrastructure).sort(), keys)
})
