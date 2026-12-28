import type { Subscription } from '@/entities/subscription'
import type { SubscriptionDevice, SubscriptionDeviceList } from '@/shared/api/generated'

export type SubscriptionGroups = { groups: { id: number; name: string }[]; total: number }
export type SubscriptionLink = { subscription_uuid: string; url: string }
export type ProductDevice = SubscriptionDevice
export type ProductDeviceList = SubscriptionDeviceList
export type SubscriptionBatchAction = 'disable' | 'enable' | 'reset_usage' | 'delete' | 'reissue'
export type SingleSubscriptionAction = Exclude<SubscriptionBatchAction, 'delete'>
export type SubscriptionBatchResult = { uuids: string[]; count: number }
export type ProductSubscriptionCreate = { note?: string; group_ids: number[]; device_limit?: number; expire_at?: string }

export type ProductSubscriptionPatch = {
  note?: string | null
  expected_version: string
  group_ids?: number[]
  expire_at?: string | null
  traffic_limit?: number | null
  device_limit?: number | null
}

export type PendingSubscriptionAction =
  | { kind: 'single'; uuid: string; action: SingleSubscriptionAction }
  | { kind: 'device-delete'; subscription: Subscription; hwid: string }
  | { kind: 'devices-reset'; subscription: Subscription }
  | { kind: 'batch'; action: SubscriptionBatchAction; uuids: string[] }

export function selectionHasManagedSubscription(items: Subscription[] | undefined, uuids: string[]) {
  return uuids.some(uuid => items?.some(item => item.uuid === uuid && item.managed))
}
