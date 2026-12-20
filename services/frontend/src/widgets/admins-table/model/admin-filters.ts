const DEFAULT_SORT = '-created_at'

export interface AdminFilters {
  sort: string
  username?: string
  usernames?: string[]
  limit: number
  offset: number
}

type AdminFilterAction =
  | { type: 'search'; username: string }
  | { type: 'page'; page: number }
  | { type: 'resize'; limit: number }
  | { type: 'sort'; column: string; fromDropdown?: boolean }

export const initialAdminFilters = (limit: number): AdminFilters => ({ sort: DEFAULT_SORT, limit, offset: 0 })

export function linkedAdminFilters(params: URLSearchParams, limit: number): AdminFilters {
  const defaults = initialAdminFilters(limit)
  const username = params.get('username')
  return username ? { ...defaults, usernames: [username] } : defaults
}

export function adminFiltersReducer(filters: AdminFilters, action: AdminFilterAction): AdminFilters {
  switch (action.type) {
    case 'search': {
      // The API and pager must move together, including when a search is cleared.
      const next = { sort: filters.sort, limit: filters.limit, offset: 0 }
      return action.username ? { ...next, username: action.username } : next
    }
    case 'page':
      return { ...filters, offset: action.page * filters.limit }
    case 'resize':
      return { ...filters, limit: action.limit, offset: 0 }
    case 'sort': {
      const { column, fromDropdown } = action
      if (fromDropdown) return { ...filters, sort: filters.sort === column ? DEFAULT_SORT : column }
      const ascending = column.replace(/^-/, '')
      const descending = '-' + ascending
      if (filters.sort === ascending) return { ...filters, sort: descending }
      return { ...filters, sort: filters.sort === descending ? DEFAULT_SORT : ascending }
    }
  }
}
