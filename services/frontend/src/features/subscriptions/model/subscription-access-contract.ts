import type { HWIDSettings, SubRule, Subscription as NativeSubscription } from '@/shared/api/generated'
import type { ResponsePolicy, ResponseRule } from './response-policy-contract'

export type SubscriptionAccessConfig = Omit<NativeSubscription, 'rules'> & {
  client_editor_version?: number
  rules: (SubRule & { name?: string; patterns?: string[]; responses?: ResponseRule[]; blocked?: boolean })[]
  browser_display?: Record<string, boolean>
  response_policy: ResponsePolicy

}

export interface SubscriptionAccessSnapshot {
  hwid: HWIDSettings
  etag: string
  config: SubscriptionAccessConfig
}
