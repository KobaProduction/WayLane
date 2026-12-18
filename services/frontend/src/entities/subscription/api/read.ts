import { fetcher } from '@/shared/api/http'
import type { Subscription, SubscriptionPage } from '../model/subscription'

export const SUBSCRIPTION_QUERY_KEY = ['waylane-product-subscriptions'] as const

export function listSubscriptions(query: string, signal: AbortSignal) {
  return fetcher<SubscriptionPage>('/api/subscriptions?' + query, { signal })
}

export function matchesSubscriptionUuid(record: Subscription | null | undefined, requested: string): boolean {
  return typeof record?.uuid === 'string' && record.uuid.toLowerCase() === requested.toLowerCase()
}

export async function readSubscription(uuid: string, signal: AbortSignal): Promise<Subscription> {
  const item = await fetcher<Subscription>('/api/subscriptions/' + encodeURIComponent(uuid), { signal })
  if (!matchesSubscriptionUuid(item, uuid)) throw Error('Subscription response does not match the requested ID')
  return item
}
