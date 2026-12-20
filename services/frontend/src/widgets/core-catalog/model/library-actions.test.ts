import { expect, test } from 'bun:test'
import type { ConfigurationOption } from '@/entities/core-config'
import { filterLibrary, libraryEngines, libraryPath } from './library-actions'

const numeric: ConfigurationOption = { id: '17', name: 'West', engine: 'xray' }
const saved = {
  id: '782baba2-2b5c-4060-9073-fe0d7dc3c7c4', name: 'East', revision: 1,
  native_summary: { listener_count: 2 }, editor_format: 'json-v1' as const,
}
const native: ConfigurationOption = { id: saved.id, name: saved.name, engine: 'blazecore', saved }
const portable = { ...native, portable: true }

test('a portable profile remains a single saved document and can be found by either engine', () => {
  const list = [numeric, portable]
  expect(filterLibrary(list, '  XRaY  ')).toEqual(list)
  expect(filterLibrary(list, 'blaze')).toEqual([portable])
  expect(filterLibrary(list, ' east ')).toEqual([portable])
  expect(filterLibrary(list, 'missing')).toEqual([])
  expect(filterLibrary([native], 'xray')).toEqual([])
  expect(libraryEngines(portable)).toBe('BlazeCore · Xray')
})

test('links preserve both editor formats and open the legacy catalog for unsupported documents', () => {
  expect(libraryPath(numeric)).toBe('/core-configurations/17')
  expect(libraryPath(portable)).toBe('/core-configurations/' + saved.id)
  expect(libraryPath({ ...native, saved: { ...saved, editor_format: 'unsupported' } })).toBe('?engine=blazecore')
})
