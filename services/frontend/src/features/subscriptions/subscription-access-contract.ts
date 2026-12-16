import type { HWIDSettings, SubRule, Subscription as NativeSubscription } from '@/service/api'
import { $fetch } from '@/service/http'
import type { ResponsePolicy, ResponseRule } from './response-policy-contract'

export interface DeviceEventSettings {
  webhook_enabled: boolean
  webhook_url: string | null
  allow_private_network?: boolean
}

export interface CommercialAccessWebhookSettings {
  enabled: boolean
  webhook_url: string | null
  timeout_seconds: number
  allow_private_network: boolean
}

export type SubscriptionAccessConfig = Omit<NativeSubscription, 'rules'> & {
  client_editor_version?: number
  rules: (SubRule & { name?: string; patterns?: string[]; responses?: ResponseRule[]; blocked?: boolean })[]
  browser_display?: Record<string, boolean>
  response_policy: ResponsePolicy
  commercial_access_webhook: CommercialAccessWebhookSettings
  device_events: DeviceEventSettings
}

export interface SubscriptionAccessSnapshot {
  hwid: HWIDSettings
  etag: string
  config: SubscriptionAccessConfig
}

export const accessQueryKey = ['/api/subscription-access'] as const
const endpoint = '/api/subscription-access'

export function getSubscriptionAccess(): Promise<SubscriptionAccessSnapshot> {
  return $fetch<SubscriptionAccessSnapshot>(endpoint)
}

/** The server compares the one subscription document before committing it. */
export function saveSubscriptionAccess(body: SubscriptionAccessSnapshot): Promise<SubscriptionAccessSnapshot> {
  return $fetch<SubscriptionAccessSnapshot>(endpoint, { method: 'PUT', body })
}
