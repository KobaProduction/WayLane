import type { BaseHost } from '@/shared/api/generated'
import { fetcher } from '@/shared/api/http'

export type HostOrderRequest = { expected: { id: number; priority: number }[]; ordered: number[] }

type OrderedHost = BaseHost & { id: number; priority: number }

function canOrder(host: BaseHost): host is OrderedHost {
  return typeof host.id === 'number' && typeof host.priority === 'number'
}

export function hostOrderRequest(previous: BaseHost[], next: BaseHost[]): HostOrderRequest | undefined {
  if (previous.length > 1000 || !previous.every(canOrder) || !next.every(canOrder)) return undefined
  return {
    expected: previous.map(({ id, priority }) => ({ id, priority })),
    ordered: next.map(({ id }) => id),
  }
}

export function saveHostOrder(request: HostOrderRequest) {
  return fetcher<void>('/api/hosts/order', { method: 'POST', body: request, retry: 0 })
}
