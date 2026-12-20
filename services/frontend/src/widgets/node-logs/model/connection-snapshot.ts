import type { Connection, ConnectionSnapshot } from '@/entities/node'

export function connectionRows(snapshot: ConnectionSnapshot, history: boolean, search: string) {
  const term = search.trim().toLowerCase()
  const rows = history ? snapshot.history : snapshot.online ?? []
  if (!term) return rows
  return rows.filter(item => [item.subscription, snapshot.owners[item.subscription], item.ip, item.inbound, item.network]
    .some(field => field?.toLowerCase().includes(term)))
}

export function subscriptionCount(rows: Connection[]) {
  return new Set(rows.map(item => item.subscription)).size
}
