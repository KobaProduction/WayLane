import { describe, expect, test } from 'bun:test'
import { adminFiltersReducer, initialAdminFilters, linkedAdminFilters } from '../admin-filters'

describe('administrator table filters', () => {
  test('a linked account is exact until the operator changes the search', () => {
    const linked = linkedAdminFilters(new URLSearchParams('username=admin&admin=3'), 10)
    expect(linked).toEqual({ ...initialAdminFilters(10), usernames: ['admin'] })
    expect(adminFiltersReducer(linked, { type: 'search', username: 'test' })).toEqual({ ...initialAdminFilters(10), username: 'test' })
    expect(adminFiltersReducer(linked, { type: 'search', username: '' })).toEqual(initialAdminFilters(10))
  })

  test('entering and clearing a search both reset pagination and keep the sort', () => {
    const initial = { ...initialAdminFilters(25), sort: 'username' }
    const search = adminFiltersReducer({ ...initial, offset: 25 }, { type: 'search', username: 'test' })
    expect(search).toEqual({ ...initial, username: 'test' })
    const page = adminFiltersReducer(search, { type: 'page', page: 2 })
    expect(page.offset).toBe(50)
    const cleared = adminFiltersReducer(page, { type: 'search', username: '' })
    expect(cleared).toEqual(initial)
    expect('username' in cleared).toBe(false)
  })

  test('resizing keeps the search and uses the new page length on the very next click', () => {
    const filters = { ...initialAdminFilters(10), username: 'test', offset: 20 }
    const resized = adminFiltersReducer(filters, { type: 'resize', limit: 50 })
    expect(resized).toEqual({ ...filters, offset: 0, limit: 50 })
    expect(adminFiltersReducer(resized, { type: 'page', page: 1 }).offset).toBe(50)
  })

  test('headers cycle direction but a dropdown selection toggles a specific order', () => {
    const initial = initialAdminFilters(25)
    const header = { type: 'sort', column: 'username' } as const
    const asc = adminFiltersReducer(initial, header)
    expect(asc.sort).toBe('username')
    const desc = adminFiltersReducer(asc, header)
    expect(desc.sort).toBe('-username')
    expect(adminFiltersReducer(desc, header)).toEqual(initial)
    const dropdown = { ...header, column: '-username', fromDropdown: true }
    expect(adminFiltersReducer(initial, dropdown)).toEqual(desc)
    expect(adminFiltersReducer(desc, dropdown)).toEqual(initial)
  })
})
