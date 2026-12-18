export type CommercialEntitlement = 'active' | 'payment_required' | 'suspended' | 'expired' | 'cancelled'

export interface ProductSubscription {
  uuid: string
  managed: boolean
  entitlement: CommercialEntitlement
  entitlement_revision: number
  edit_version?: string | null
  edit_group_options?: { id: number; name: string }[] | null
  group_ids: number[]
  technical_status: string | null
  expire_at: string | null
  used_traffic?: number | null
  last_traffic_at?: string | null
  traffic_limit: number | null
  effective_device_limit: number | null
  device_tracking: boolean
  device_limit: number | null
}

export type ProductSubscriptionList = { items: ProductSubscription[]; total: number; limit: number; offset: number }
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
  | { kind: 'rotate'; subscription: ProductSubscription }
  | { kind: 'device-delete'; subscription: ProductSubscription; hwid: string }
  | { kind: 'devices-reset'; subscription: ProductSubscription }
  | { kind: 'batch'; action: SubscriptionBatchAction; uuids: string[] }

export function selectionHasManagedSubscription(items: ProductSubscription[] | undefined, uuids: string[]) {
  return uuids.some(uuid => items?.some(item => item.uuid === uuid && item.managed))
}

export function subscriptionStatusKey(status: ProductSubscription['technical_status']) {
  const values = ['active', 'disabled', 'on_hold', 'limited', 'expired']
  return 'subscriptionOperator.technicalStates.' + (status && values.includes(status) ? status : 'unknown')
}
