import assert from 'node:assert/strict'
import { test } from 'node:test'
import { consumeGroupCreateIntent } from './group-create-intent'

test('group creation links require permission and consume one exact intent without dropping other filters', () => {
  const query = new URLSearchParams('create=1&search=fixture')
  assert.equal(consumeGroupCreateIntent(query, false), null)
  const rest = consumeGroupCreateIntent(query, true)
  assert.equal(rest?.toString(), 'search=fixture')
  assert.equal(query.get('create'), '1')
  assert.equal(consumeGroupCreateIntent(rest!, true), null)
  assert.equal(consumeGroupCreateIntent(new URLSearchParams('create=1&create=other'), true), null)
  assert.equal(consumeGroupCreateIntent(new URLSearchParams('create=true'), true), null)
})
