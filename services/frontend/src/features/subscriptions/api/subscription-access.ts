import { $fetch } from '@/shared/api/http'
import type { SubscriptionAccessSnapshot } from '../model/subscription-access-contract'

export const accessQueryKey = ['/api/subscription-access'] as const
const endpoint = '/api/subscription-access'

export function getSubscriptionAccess(): Promise<SubscriptionAccessSnapshot> {
  return $fetch<SubscriptionAccessSnapshot>(endpoint)
}

/** The server compares the one subscription document before committing it. */
export function saveSubscriptionAccess(body: SubscriptionAccessSnapshot): Promise<SubscriptionAccessSnapshot> {
  return $fetch<SubscriptionAccessSnapshot>(endpoint, { method: 'PUT', body })
}
