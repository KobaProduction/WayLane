import { useMemo } from 'react'
import { useConfigurationHostCounts } from '@/entities/core-config'
import { countNodesByConfiguration, useServerAssignments } from '@/entities/node'

type Access = { canReadNodes: boolean; canReadHosts: boolean }
type Counter = (id: string) => number | undefined
export type LibraryUsage = { nodes?: Counter; hosts?: Counter }

export function useLibraryUsage({ canReadNodes, canReadHosts }: Access) {
  const assignments = useServerAssignments(canReadNodes)
  const counts = useMemo(() => assignments.data && countNodesByConfiguration(assignments.data), [assignments.data])
  const hosts = useConfigurationHostCounts(counts && [...counts.keys()].sort(), canReadHosts && (!canReadNodes || !assignments.isPending))
  const usage: LibraryUsage = {}
  if (canReadNodes) usage.nodes = id => counts && (counts.get(id) ?? 0)
  if (canReadHosts) usage.hosts = id => hosts.isError ? undefined : hosts.data && (hosts.data[id] ?? 0)
  function refresh() {
    if (canReadNodes) void assignments.refetch()
    if (canReadHosts) void hosts.refetch()
  }
  return { usage, refresh, refreshing: assignments.isFetching || hosts.isFetching }
}
