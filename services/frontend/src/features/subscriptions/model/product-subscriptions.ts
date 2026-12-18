import type { Subscription } from '@/entities/subscription'

export type SubscriptionGroups = { groups: { id: number; name: string }[]; total: number }
export type SubscriptionLink = { subscription_uuid: string; url: string }
export type ProductDevice = { hwid: string; device_os: string | null; os_version: string | null; device_model: string | null; created_at: string; last_used_at: string }
export type ProductDeviceList = { devices: ProductDevice[]; count: number }
export type SubscriptionBatchAction = 'disable' | 'enable' | 'reset_usage' | 'delete' | 'reissue'
export type SingleSubscriptionAction = Exclude<SubscriptionBatchAction, 'delete'>
export type SubscriptionBatchResult = { uuids: string[]; count: number }
export type ProductSubscriptionCreate = { group_ids: number[]; device_limit?: number; expire_at?: string }

export type ProductSubscriptionPatch = {
  expected_version: string
  group_ids?: number[]
  expire_at?: string | null
  traffic_limit?: number | null
  device_limit?: number | null
}

export type PendingSubscriptionAction =
  | { kind: 'single'; uuid: string; action: SingleSubscriptionAction }
  | { kind: 'rotate'; subscription: Subscription }
  | { kind: 'device-delete'; subscription: Subscription; hwid: string }
  | { kind: 'devices-reset'; subscription: Subscription }
  | { kind: 'batch'; action: SubscriptionBatchAction; uuids: string[] }

export function selectionHasManagedSubscription(items: Subscription[] | undefined, uuids: string[]) {
  return uuids.some(uuid => items?.some(item => item.uuid === uuid && item.managed))
}
