import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { SUBSCRIPTION_QUERY_KEY } from '@/entities/subscription'
import { subscribeToEvents } from '@/shared/api/server-events'
import { catalogTrafficRefresh } from './catalog-traffic'

export const catalogTrafficKey = [...SUBSCRIPTION_QUERY_KEY, 'catalog'] as const

export function useCatalogTraffic(adminId: number | null | undefined, ownerId: number | null) {
  const client = useQueryClient()
  useEffect(() => {
    if (adminId == null) return
    const updates = catalogTrafficRefresh(client, catalogTrafficKey)
    const close = subscribeToEvents({
      path: '/api/subscriptions/traffic/events' + (ownerId === null ? '' : '?owner_id=' + ownerId),
      events: ['subscriptions.ready', 'subscriptions.traffic', 'keepalive'],
      receive(type) {
        if (type !== 'keepalive') void updates.refresh()
      },
      // Keep the last confirmed values until the next ready event catches up.
      disconnected() {},
    })
    return () => { close(); updates.close() }
  }, [adminId, ownerId, client])
}
