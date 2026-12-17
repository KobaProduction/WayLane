import { condition, serializeCondition } from './blaze-conditions'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pointerOffset, parseProjection, portableTemplate, protectedFile, readProtectedFile, updateRealityTargets } from './blaze-protected-file'

const projection = JSON.stringify({ version: 1, inbounds: { edge: { protocol: { password: { $waylane_protected: 'opaque' } } } }, settings: {} })

test('protected projection is bound to the saved document and revision', () => {
  const file = protectedFile('a', 2, projection)
  assert.equal(readProtectedFile(file, 'b', 2), null)
  assert.equal(readProtectedFile(file, 'a', 3), null)
  assert.deepEqual(parseProjection(readProtectedFile(file, 'a', 2)!), JSON.parse(projection))
  assert.equal(parseProjection('[]'), null)
  assert.ok(!portableTemplate(projection).includes('opaque'))
  assert.ok(portableTemplate(projection).includes('REPLACE_WITH_VALUE'))
})

test('REALITY editor preserves unrelated fields and sections', () => {
  const next = JSON.parse(updateRealityTargets(projection, JSON.stringify([{ name: 'edge', protocol: { reality_targets: ['new'] } }])))
  assert.deepEqual(next.inbounds.edge.protocol.password.$waylane_protected, 'opaque')
  assert.deepEqual(next.inbounds.edge.protocol.reality_targets, ['new'])
  assert.deepEqual(next.settings, {})
})

test('named pointer locates the edited value even when siblings share a key', () => {
  const text = JSON.stringify({ inbounds: { a: { values: [1, 2] }, 'b/~': { values: [3, 4] } } })
  assert.equal(pointerOffset(text, '/inbounds/b~1~0/values/1'), text.indexOf('4'))
  assert.equal(pointerOffset(text, '/inbounds/b/values/1'), null)
})

test('incomplete groups never replace concealed conditions', () => {
  const group = condition('all')
  assert.equal(serializeCondition(group), null)
  group.children[0].text = 'example.net'
  const negative = condition('not')
  negative.children[0] = { ...condition('ip_cidr'), text: '10.0.0.0/8' }
  group.children.push(negative)
  assert.deepEqual(serializeCondition(group), [{ domain: ['example.net'] }, { not: { ip_cidr: ['10.0.0.0/8'] } }])
})
