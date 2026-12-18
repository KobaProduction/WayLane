import { type Subscription } from '@/entities/subscription'
import { expect, test } from 'bun:test'
import { accessFormDefaults, findOverlappingAccessRules, subscriptionAccessPayload } from './access-form-values'
import { subscriptionSchema } from './subscription-settings-schema'
import { selectionHasManagedSubscription } from './product-subscriptions'

test('draft payload normalizes headers and chooses one recommended client per platform and HWID profile', () => {
  const app = { name: ' First ', platform: 'android' as const, recommended: true, download_links: [{ name: ' APK ', url: 'https://example.test/app', language: 'en' as const }] }
  const input = {
    ...accessFormDefaults, profile_title: ' title ', response_headers: { ' X-Example ': ' enabled ', empty: ' ' },
    rules: [{ pattern: ' Happ ', target: 'xray' as const, response_headers: { ' X-Rule ': ' One ' } }],
    applications: [app, { ...app, name: ' Second ' }, { ...app, name: 'Hwid', show_when_hwid_enabled: true }],
  }
  const payload = subscriptionAccessPayload(subscriptionSchema.parse(input))
  expect(payload.profile_title).toBe('title')
  expect(payload.response_headers).toEqual({ 'X-Example': 'enabled' })
  expect(payload.rules).toEqual([{ pattern: 'Happ', target: 'xray', response_headers: { 'X-Rule': 'One' } }])
  expect(payload.applications.map(({ name, recommended }) => [name, recommended])).toEqual([['First', true], ['Second', false], ['Hwid', true]])
})

test('shadowed client rules hold current order and record only earlier overlapping declarations', () => {
  expect(findOverlappingAccessRules([{ pattern: 'Happ', target: 'xray' }, { pattern: '.*', target: 'links' }, { pattern: 'Client', target: 'xray' }])).toEqual([{ index: 2, pattern: 'Client' }])
})

const subscription: Subscription = {
  uuid: 'local', managed: false, entitlement: 'active', entitlement_revision: 1, technical_status: null,
  expire_at: null, traffic_limit: null, effective_device_limit: null, device_tracking: false, device_limit: null, group_ids: [],
}

test('bulk edit gating checks only selected core-managed subscriptions', () => {
  const items = [subscription, { ...subscription, uuid: 'core', managed: true }]
  expect(selectionHasManagedSubscription(items, ['local', 'missing'])).toBe(false)
  expect(selectionHasManagedSubscription(items, ['local', 'core'])).toBe(true)
  expect(selectionHasManagedSubscription(undefined, ['core'])).toBe(false)
})
