import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EMPTY_BLAZE_DOCUMENT_CHANGES, blazeEditorDocumentPayload, hasBlazeDocumentChanges,
  stageBlazeGroup, stageBlazeRoute,
} from './blaze-document-draft'

test('native routing and policy changes share one document draft and collapse when reverted', () => {
  const routed = stageBlazeRoute(EMPTY_BLAZE_DOCUMENT_CHANGES,
    { name: 'vpn', mode: 'group', group_name: 'egress' }, 'direct')
  const grouped = stageBlazeGroup(routed,
    { name: 'egress', strategy: 'selector', default: 'first' },
    { strategy: 'round-robin', default: null })
  assert.equal(hasBlazeDocumentChanges(grouped), true)
  assert.deepEqual(blazeEditorDocumentPayload(5, 'Native core', grouped, null), {
    expected_revision: 5, name: 'Native core',
    routing_links: [{ name: 'vpn', mode: 'group', group_name: 'egress' }],
    group_policies: [{ name: 'egress', strategy: 'selector', default: 'first' }],
  })
  const revertedRoute = stageBlazeRoute(grouped,
    { name: 'vpn', mode: 'direct', group_name: null }, 'direct')
  const revertedGroup = stageBlazeGroup(revertedRoute,
    { name: 'egress', strategy: 'round-robin', default: null },
    { strategy: 'round-robin', default: null })
  assert.equal(hasBlazeDocumentChanges(revertedGroup), false)
  assert.equal(Object.keys(grouped.routing).length, 1, 'source draft must not be mutated')
})

test('native names that resemble object internals cannot corrupt the staged operation table', () => {
  const routed = stageBlazeRoute(EMPTY_BLAZE_DOCUMENT_CHANGES,
    { name: '__proto__', mode: 'direct', group_name: null }, '')
  const grouped = stageBlazeGroup(routed,
    { name: 'constructor', strategy: 'selector', default: 'edge' },
    { strategy: 'round-robin', default: null })
  assert.equal(Object.keys(grouped.routing).length, 1)
  assert.equal(Object.keys(grouped.groups).length, 1)
  assert.equal(blazeEditorDocumentPayload(2, null, grouped, null).routing_links[0].name, '__proto__')
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'name'), false)
})

test('protected JSON and route changes are sent through one versioned Save', () => {
  const native = [{ name: 'listener', protocol: { password: 'write-only replacement' } }]
  const payload = blazeEditorDocumentPayload(3, null, EMPTY_BLAZE_DOCUMENT_CHANGES, native)
  assert.deepEqual(payload, {
    expected_revision: 3, protected_entries: native, routing_links: [], group_policies: [],
  })
  assert.equal('name' in payload, false)
})
