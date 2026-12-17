import type { Subscription } from '@/entities/subscription'
import { fetcher } from '@/shared/api/http'

type SubscriptionList = { items: Subscription[]; total: number; limit: number; offset: number }
type Groups = { groups: { id: number; name: string; is_disabled: boolean }[]; total: number }
type SubscriptionLink = { subscription_uuid: string; url: string }
type Device = { hwid: string; device_os: string | null; os_version: string | null; device_model: string | null; created_at: string; last_used_at: string }
type DeviceList = { devices: Device[]; count: number }
export type BatchAction = 'disable' | 'enable' | 'reset_usage' | 'delete' | 'reissue'
type BatchResult = { uuids: string[]; count: number }

type NewSubscription = { group_ids: number[]; device_limit?: number; expire_at?: string }

const endpoint = '/api/subscriptions'

export function listSubscriptions(pageSize: number, offset: number) {
  return fetcher<SubscriptionList>(`${endpoint}?limit=${pageSize}&offset=${offset}`)
}

export function listSubscriptionGroups() {
  return fetcher<Groups>('/api/groups?limit=100&offset=0')
}

export function listSubscriptionDevices(uuid: string) {
  return fetcher<DeviceList>(`${endpoint}/${uuid}/devices`)
}

export function createSubscription(data: NewSubscription) {
  return fetcher<Subscription>(endpoint, { method: 'POST', body: data })
}

export function rotateSubscriptionAccess(uuid: string) {
  return fetcher<SubscriptionLink>(`${endpoint}/${uuid}/rotate-access`, { method: 'POST' })
}

export function deleteSubscriptionDevice(uuid: string, hwid: string) {
  return fetcher(`${endpoint}/${uuid}/devices/${encodeURIComponent(hwid)}`, { method: 'DELETE' })
}

export function resetSubscriptionDevices(uuid: string) {
  return fetcher(`${endpoint}/${uuid}/devices/reset`, { method: 'POST' })
}

export function updateSubscriptionsInBulk(action: BatchAction, uuids: string[]) {
  return fetcher<BatchResult>(`${endpoint}/bulk/${action}`, { method: 'POST', body: { uuids } })
}

export function readSubscriptionLink(uuid: string) {
  return fetcher<SubscriptionLink>(`${endpoint}/${uuid}/link`)
}
