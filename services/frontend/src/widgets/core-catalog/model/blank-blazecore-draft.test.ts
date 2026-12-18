import { expect, test } from 'bun:test'
import { blankBlazeCoreBody, suggestBlankBlazeCoreName } from './blank-blazecore-draft'

test('a legacy record supplies only a new name, never its identity or material', () => {
  const original = Object.freeze({ id: 'legacy-id', name: ' Original ', revision: 7, assignments: ['test-node'] })
  const suggested = suggestBlankBlazeCoreName(original.name)
  expect(suggested).toBe('Original (v1)')
  expect(blankBlazeCoreBody(suggested)).toEqual({ name: 'Original (v1)', editor_format: 'json-v1' })
  expect(original).toEqual({ id: 'legacy-id', name: ' Original ', revision: 7, assignments: ['test-node'] })
})

test('the initial name respects dialog limit and remains editable', () => {
  const suggested = suggestBlankBlazeCoreName('a'.repeat(160))
  expect(suggested).toHaveLength(128)
  expect(suggestBlankBlazeCoreName('  ')).toBe('')
  expect(blankBlazeCoreBody(' Chosen name ')).toEqual({ name: 'Chosen name', editor_format: 'json-v1' })
})
