import type { QueryClient } from '@tanstack/react-query'
import { getGetRolesQueryKey, getGetRolesSimpleQueryKey } from '@/shared/api/generated'

export function refreshAdminRoleLists(client: QueryClient) {
  return Promise.all([
    client.invalidateQueries({ queryKey: getGetRolesQueryKey() }),
    client.invalidateQueries({ queryKey: getGetRolesSimpleQueryKey() }),
  ])
}
