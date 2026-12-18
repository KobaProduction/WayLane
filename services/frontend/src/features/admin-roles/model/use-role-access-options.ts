import { useMemo } from 'react'
import { useGetAllGroups, useGetSubscriptionTemplatesSimple } from '@/shared/api/generated'

export type RoleAccessOption = { id: number; name: string }

export type RoleAccessLookup = {
  options: RoleAccessOption[]
  state: 'loading' | 'ready' | 'error'
  busy: boolean
  retry: () => void
}

type LookupQuery = { isPending: boolean; isError: boolean; isFetching: boolean; refetch: () => Promise<unknown> }

function lookupOptions(options: RoleAccessOption[], query: LookupQuery): RoleAccessLookup {
  const state = query.isError ? 'error' : query.isPending ? 'loading' : 'ready'
  return { options: state === 'ready' ? options : [], state, busy: query.isFetching, retry: () => { void query.refetch() } }
}

export function useRoleAccessOptions(open: boolean) {
  const groups = useGetAllGroups({}, { query: { enabled: open } })
  const templates = useGetSubscriptionTemplatesSimple(undefined, { query: { enabled: open } })
  const groupOptions = useMemo(() => (groups.data?.groups || []).map(group => ({ id: group.id, name: group.name || `#${group.id}` })), [groups.data?.groups])
  const templateOptions = useMemo(() => (templates.data?.templates || []).map(tpl => ({ id: tpl.id, name: tpl.name || `#${tpl.id}` })), [templates.data?.templates])
  return { groups: lookupOptions(groupOptions, groups), templates: lookupOptions(templateOptions, templates) }
}
