import { describe, expect, it } from 'bun:test'
import { areVisibleGroupsSelected, updateVisibleGroupSelection } from './group-selection'

describe('group chooser selection across a filtered view', () => {
  it('does not present an equally sized different selection as selected', () => {
    expect(areVisibleGroupsSelected([1, 2], [3, 4])).toBe(false)
    expect(areVisibleGroupsSelected([1, 2, 3], [2, 3])).toBe(true)
    expect(areVisibleGroupsSelected([1], [])).toBe(false)
  })

  it('changes only the visible subset without dropping other groups', () => {
    expect(updateVisibleGroupSelection([1, 2], [2, 3], true)).toEqual([1, 2, 3])
    expect(updateVisibleGroupSelection([1, 2, 3], [2, 3], false)).toEqual([1])
  })
})
