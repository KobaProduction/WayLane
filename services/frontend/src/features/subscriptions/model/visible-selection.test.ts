import { describe, expect, test } from 'bun:test'
import { pageSelectionState, updateVisibleSelection } from './visible-selection'

describe('page-wise selection', () => {
  test('reports only the displayed IDs, not the number selected in other pages', () => {
    expect(pageSelectionState([21, 22], [11, 12])).toBe(false)
    expect(pageSelectionState([21, 12], [11, 12])).toBe('indeterminate')
    expect(pageSelectionState([21, 11, 12], [11, 12])).toBe(true)
    expect(pageSelectionState([21], [])).toBe(false)
  })

  test('adds the visible page and removes only visible IDs, preserving other memberships', () => {
    expect(updateVisibleSelection([99, 12], [11, 12], true)).toEqual([99, 12, 11])
    expect(updateVisibleSelection([99, 12, 11], [11, 12], false)).toEqual([99])
  })
})
