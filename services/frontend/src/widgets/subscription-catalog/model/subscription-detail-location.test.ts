import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { readDetailUuid, subscriptionDetailSearch } from './subscription-detail-location'

const uuid = '3bc58ff6-2232-4e16-9f4d-69d705be46a4'

test('detail navigation preserves catalog filters and does not duplicate its selector', () => {
  const previous = '?q=alpha&group=one&group=two'
  const next = subscriptionDetailSearch(previous, uuid)
  assert.equal(readDetailUuid(next), uuid)
  assert.equal(subscriptionDetailSearch(next, uuid), next)
  assert.equal(subscriptionDetailSearch(next, null), previous)
})

test('direct-entry detail close produces a bare list and invalid parameters never become resource requests', () => {
  assert.equal(subscriptionDetailSearch('?subscription=' + uuid, null), '')
  for (const search of ['', '?subscription=', '?subscription=%2E%2E', '?subscription=group-options']) {
    assert.equal(readDetailUuid(search), null)
  }
})
