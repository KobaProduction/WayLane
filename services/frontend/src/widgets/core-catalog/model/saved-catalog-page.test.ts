import { expect, test } from 'bun:test'
import { decodeSavedCatalogPage } from './saved-catalog-page'

const document = {
  id: '93b1f024-0e22-4367-8901-d4c2ed44f2bd', name: 'Synthetic core', revision: 1,
  editor_format: 'json-v1', native_summary: { listener_count: 1, names: ['synthetic'] },
}

test('old, malformed or oversized catalog data is unavailable, not a valid empty page', () => {
  for (const payload of [
    '<!doctype html>', { items: [document], count: 1 },
    { items: [document, document], next_offset: null },
    { items: [document], next_offset: 2 },
    { items: [{ ...document, id: 'legacy-id' }], next_offset: null },
  ]) {
    expect(() => decodeSavedCatalogPage(payload, 0, 1)).toThrow(TypeError)
  }
})

test('accepts a bounded current page, a legitimate final page and no unverified format', () => {
  expect(decodeSavedCatalogPage({ items: [document], next_offset: 6 }, 5, 1).items[0]?.editor_format).toBe('json-v1')
  expect(decodeSavedCatalogPage({ items: [], next_offset: null }, 6, 1)).toEqual({ items: [], next_offset: null })
  const unknown = { ...document, editor_format: 'not-verified', native_summary: { names: [{ raw: 'private' }] } }
  const item = decodeSavedCatalogPage({ items: [unknown], next_offset: null }, 2, 1).items[0]
  expect(item?.editor_format).toBeUndefined()
  expect(item?.native_summary.names).toEqual([])
})
