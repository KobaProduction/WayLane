import { expect, test } from 'bun:test'
import { catalogEmptyState, filterCatalogRows } from './catalog-search'

const rows = [{ name: 'Alpha', kind: 'JSON' }, { name: null, kind: 'YAML' }, { name: 'Bravo' }]
const fields = (row: (typeof rows)[number]) => [row.name, row.kind]

test('search trims and folds the query, retains order and skips missing fields', () => {
  expect(filterCatalogRows(rows, ' A ', fields)).toEqual(rows)
  expect(filterCatalogRows(rows, ' YaML ', fields)).toEqual([rows[1]])
  expect(filterCatalogRows(rows, '  ', fields)).toBe(rows)
  expect(filterCatalogRows(undefined, 'yaml', fields)).toBeUndefined()
})

test('only an empty ready catalog chooses between its default and no-results states', () => {
  expect(catalogEmptyState(undefined, 'abc', true)).toEqual({ isEmpty: false, isSearchEmpty: false })
  expect(catalogEmptyState([], '  ', false)).toEqual({ isEmpty: true, isSearchEmpty: false })
  expect(catalogEmptyState([], ' abc ', false)).toEqual({ isEmpty: false, isSearchEmpty: true })
  expect(catalogEmptyState(rows, 'abc', false)).toEqual({ isEmpty: false, isSearchEmpty: false })
})
