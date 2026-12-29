import { expect, test } from 'bun:test'
import { catalogApiQuery, readCatalogLocation, selectCatalogOwner, updateCatalogLocation } from './catalog-filters'

test('subscription view keeps URL identity, sorted and deduplicated multi-group filters, and API wire names', () => {
  const params = new URLSearchParams('subscription=example&uuid=AAAA-b&status=disabled&group=4&group=2&group=4&offset=60&sort=-used_traffic')
  const filters = readCatalogLocation(params)
  expect(filters).toEqual({ uuid: 'aaaa-b', status: 'disabled', groups: [2, 4], offset: 60, sort: '-used_traffic' })
  expect(updateCatalogLocation(params, { ...filters, offset: 0 }).get('subscription')).toBe('example')
  expect(catalogApiQuery(filters)).toBe('limit=30&offset=60&sort=-used_traffic&uuid_search=aaaa-b&technical_status=disabled&group_ids=2&group_ids=4')
})

test('last traffic order survives navigation and reaches the API in both directions', () => {
  for (const sort of ['-last_traffic_at', 'last_traffic_at'] as const) {
    const params = new URLSearchParams()
    const location = updateCatalogLocation(params, { ...readCatalogLocation(params), sort })
    const query = new URLSearchParams(catalogApiQuery(readCatalogLocation(location)))
    expect(query.get('sort')).toBe(sort)
  }
})

test('inherited invalid URL filters never widen selected operator actions', () => {
  const filters = readCatalogLocation(new URLSearchParams('offset=-2&sort=note&status=unlisted&group=NaN&group=0&uuid=nope!'))
  expect(filters).toEqual({ offset: 0, sort: '-created_at', groups: [], uuid: '', status: '' })
})

test('owner changes preserve filters, reset pagination and remove an open detail', () => {
  const params = new URLSearchParams('owner=3&group=4&offset=60&subscription=abc&status=disabled')
  const scoped = selectCatalogOwner(params, 5)
  expect(scoped.toString()).toBe('group=4&status=disabled&owner=5')
  const query = catalogApiQuery(readCatalogLocation(scoped), 5)
  expect(new URLSearchParams(query).get('owner_id')).toBe('5')
  expect(selectCatalogOwner(scoped, null).toString()).toBe('group=4&status=disabled')
  expect(params.get('owner')).toBe('3')
})
