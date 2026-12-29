import type { QueryClient, QueryKey } from '@tanstack/react-query'

async function refreshActive(client: QueryClient, queryKey: QueryKey, closed: () => boolean) {
  const filters = { queryKey, type: 'active' as const }
  // An initial GET already in flight may have started before this signal.
  if (client.isFetching(filters))
    await client.refetchQueries({ ...filters, fetchStatus: 'fetching' }, { cancelRefetch: false })
  if (!closed()) await client.refetchQueries(filters)
}

// One in-flight refresh and at most one follow-up when more commits arrive during a slow read.
export function catalogTrafficRefresh(client: QueryClient, queryKey: QueryKey) {
  let pending = false
  let running = false
  let closed = false

  async function refresh() {
    pending = true
    if (running || closed) return
    running = true
    try {
      while (pending && !closed) {
        pending = false
        await refreshActive(client, queryKey, () => closed)
      }
    } finally {
      running = false
    }
  }

  return { refresh, close: () => { closed = true } }
}
