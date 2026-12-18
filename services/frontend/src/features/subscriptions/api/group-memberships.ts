import { fetcher } from '@/shared/api/http'

export const GROUP_MEMBERSHIPS = ['waylane-group-memberships'] as const
type Query = { assigned: boolean; search: string; limit: number; offset: number }

export function getGroupMemberships(id: number, query: Query, signal: AbortSignal) {
  return fetcher<{ uuids: string[]; total: number }>(`/api/group/${id}/subscriptions`, { query, signal })
}
