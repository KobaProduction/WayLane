import type { Subscription as NativeSubscription } from '@/service/api'
import { $fetch } from '@/service/http'
import type { ResponsePolicy } from './response-policy-contract'

export interface DeviceAdmissionSettings {
  webhook_enabled: boolean
  webhook_url: string | null
  device_check_url: string | null
}

export type DeliverySettings = NativeSubscription & {
  browser_display?: Record<string, boolean>
}

export interface SubscriptionAccessSnapshot {
  etag: string
  response_revision: number
  config: {
    delivery: DeliverySettings
    responses: ResponsePolicy
    devices: DeviceAdmissionSettings
  }
}

export const accessQueryKey = ['/api/subscription-access'] as const
const endpoint = '/api/subscription-access'

export function getSubscriptionAccess(): Promise<SubscriptionAccessSnapshot> {
  return $fetch<SubscriptionAccessSnapshot>(endpoint)
}

/** The server compares all three current owners before committing any change. */
export function saveSubscriptionAccess(body: SubscriptionAccessSnapshot): Promise<SubscriptionAccessSnapshot> {
  return $fetch<SubscriptionAccessSnapshot>(endpoint, { method: 'PUT', body })
}
