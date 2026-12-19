import { expect, test } from 'bun:test'
import { savedRemovalGuard } from './saved-removal'
import { activeCatalogEngines, catalogEngine } from './catalog-engines'

test('only active engines offered while old metadata bookmarks remain readable', () => {
  expect(activeCatalogEngines).toEqual(['xray', 'blazecore'])
  expect(catalogEngine('wg')).toBe('legacy')
  expect(catalogEngine('legacy')).toBe('legacy')
})

test('removal requires current complete inventory and never allows an assigned document', () => {
  const node = { node_uuid: 'test-node-only', display_name: 'Synthetic' }
  expect(savedRemovalGuard(false, false, { items: [], count: 0 }).state).toBe('forbidden')
  expect(savedRemovalGuard(true, true, { items: [], count: 0 }).state).toBe('loading')
  expect(savedRemovalGuard(true, false).state).toBe('unavailable')
  expect(savedRemovalGuard(true, false, { items: [], count: 1 }).state).toBe('unavailable')
  expect(savedRemovalGuard(true, false, { items: [node], count: 1 })).toEqual({ state: 'assigned', nodes: [node] })
  expect(savedRemovalGuard(true, false, { items: [], count: 0 }).state).toBe('unassigned')
})
