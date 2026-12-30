import { fetcher } from '@/shared/api/http'
import type { Subscription } from '@/entities/subscription'
import type {
  ProductDeviceList, ProductSubscriptionCreate, ProductSubscriptionPatch, SubscriptionBatchAction,
  SubscriptionBatchResult, SubscriptionGroups, SubscriptionLink,
} from '../model/product-subscriptions'

export const PRODUCT_SUBSCRIPTION_GROUPS = ['waylane-subscription-groups'] as const
export const PRODUCT_SUBSCRIPTION_DEVICES = ['waylane-product-subscription-devices'] as const

export const getSubscriptionGroups = (search: string, limit: number, offset: number, signal: AbortSignal, forCatalog = false) =>
  fetcher<SubscriptionGroups>('/api/subscriptions/group-options', { query: { search, limit, offset, for_catalog: forCatalog || undefined }, signal })
export const patchProductSubscription = (uuid: string, data: ProductSubscriptionPatch) =>
  fetcher<Subscription>(`/api/subscriptions/${encodeURIComponent(uuid)}`, { method: 'PATCH', body: data, retry: 0 })
export const updateDevicePeer = (uuid: string, hwid: string, body: {
  revision: number; enabled: boolean; routes: string[]; peer_endpoint: string; peer_keepalive: number
  remote_endpoint: string; dns: string; client_routes: string; mtu: number; keepalive: number
}) => fetcher<void>(`/api/subscriptions/${encodeURIComponent(uuid)}/devices/${encodeURIComponent(hwid)}/wireguard`,
  { method: 'PUT', body, retry: 0 })

export const getProductSubscriptionDevices = (uuid: string) => fetcher<ProductDeviceList>(`/api/subscriptions/${uuid}/devices`)
export const createProductSubscription = (data: ProductSubscriptionCreate) =>
  fetcher<Subscription>('/api/subscriptions', { method: 'POST', body: data })
export const deleteProductSubscriptionDevice = ({ subscription, hwid }: { subscription: Subscription; hwid: string }) =>
  fetcher(`/api/subscriptions/${subscription.uuid}/devices/${encodeURIComponent(hwid)}`, { method: 'DELETE' })
export const resetProductSubscriptionDevices = (item: Subscription) =>
  fetcher(`/api/subscriptions/${item.uuid}/devices/reset`, { method: 'POST' })
export const batchProductSubscriptions = ({ action, uuids }: { action: SubscriptionBatchAction; uuids: string[] }) =>
  fetcher<SubscriptionBatchResult>(`/api/subscriptions/bulk/${action}`, { method: 'POST', body: { uuids } })
export const getProductSubscriptionLink = (item: Subscription) =>
  fetcher<SubscriptionLink>(`/api/subscriptions/${item.uuid}/link`)
