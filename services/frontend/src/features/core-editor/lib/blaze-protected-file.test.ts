import { condition, serializeCondition } from './blaze-conditions'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pointerOffset, parseProjection, portableTemplate, protectedFile, readProtectedFile } from './blaze-protected-file'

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

test('canonical protected projection preserves opaque keys and unrelated sections', () => {
  const document = JSON.parse(projection)
  document.inbounds.edge.protocol.reality_targets = [{ target_index: 0, fields: { private_key: { $waylane_protected: 'other' } } }]
  const next = parseProjection(JSON.stringify(document))
  assert.deepEqual(next, document)
  assert.equal(parseProjection(JSON.stringify([document.inbounds.edge])), null)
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
