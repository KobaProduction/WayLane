type Entitlement = 'active' | 'payment_required' | 'suspended' | 'expired' | 'cancelled'

export type Subscription = {
  uuid: string
  managed: boolean
  entitlement: Entitlement
  entitlement_revision: number
  technical_status: string | null
  expire_at: string | null
  traffic_limit: number | null
  device_limit: number | null
}
