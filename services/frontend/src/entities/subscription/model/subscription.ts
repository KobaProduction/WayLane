export type CommercialEntitlement = 'active' | 'payment_required' | 'suspended' | 'expired' | 'cancelled'

export interface Subscription {
  note?: string | null
  allowed_actions?: string[]
  owner?: { id: number; username: string }
  uuid: string
  managed: boolean
  payment_required?: boolean
  entitlement: CommercialEntitlement
  entitlement_revision: number
  edit_version?: string | null
  edit_group_options?: { id: number; name: string }[] | null
  group_ids: number[]
  technical_status: string | null
  expire_at: string | null
  used_traffic?: number | null
  last_traffic_at?: string | null
  last_refresh_at?: string | null
  traffic_limit: number | null
  effective_device_limit: number | null
  inherited_device_limit?: number | null
  inherited_device_tracking?: boolean
  device_count?: number | null
  device_tracking: boolean
  device_limit: number | null
}

export type SubscriptionPage = {
  items: Subscription[]
  total: number
  limit: number
  offset: number
  owner_scope_id?: number
  owner_scope_name?: string
}

export function subscriptionState(item: Subscription) {
  const technical = item.technical_status
  const restricted = item.entitlement !== 'active' && (item.managed || item.payment_required || item.entitlement !== 'payment_required')
  if (technical === 'active' && restricted) return { status: 'limited', label: 'subscriptionState_' + item.entitlement }
  return { status: technical ?? 'unknown', label: subscriptionStatusKey(technical) }
}

export function subscriptionStatusKey(status: Subscription['technical_status']) {
  const values = ['active', 'disabled', 'on_hold', 'limited', 'expired']
  return 'subscriptionOperator.technicalStates.' + (status && values.includes(status) ? status : 'unknown')
}
