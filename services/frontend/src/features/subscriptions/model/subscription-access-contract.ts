import type { HWIDSettings, SubRule, Subscription as NativeSubscription } from '@/shared/api/generated'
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
