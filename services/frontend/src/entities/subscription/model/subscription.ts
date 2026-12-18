export type CommercialEntitlement = 'active' | 'payment_required' | 'suspended' | 'expired' | 'cancelled'

export interface Subscription {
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

export type SubscriptionPage = {
  items: Subscription[]
  total: number
  limit: number
  offset: number
  owner_scope_id?: number
}

export function subscriptionStatusKey(status: Subscription['technical_status']) {
  const values = ['active', 'disabled', 'on_hold', 'limited', 'expired']
  return 'subscriptionOperator.technicalStates.' + (status && values.includes(status) ? status : 'unknown')
}
