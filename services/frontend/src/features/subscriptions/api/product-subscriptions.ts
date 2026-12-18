import { fetcher } from '@/shared/api/http'
import type {
  ProductDeviceList, ProductSubscription, ProductSubscriptionCreate, ProductSubscriptionList, ProductSubscriptionPatch, SubscriptionBatchAction,
  SubscriptionBatchResult, SubscriptionGroups, SubscriptionLink,
} from '../model/product-subscriptions'

export const PRODUCT_SUBSCRIPTIONS = ['waylane-product-subscriptions'] as const
export const PRODUCT_SUBSCRIPTION_GROUPS = ['waylane-subscription-groups'] as const
export const PRODUCT_SUBSCRIPTION_DEVICES = ['waylane-product-subscription-devices'] as const

export const getProductSubscriptions = (query: string, signal: AbortSignal) =>
  fetcher<ProductSubscriptionList>('/api/subscriptions?' + query, { signal })
export const getSubscriptionGroups = (search: string, limit: number, offset: number, signal: AbortSignal, forCatalog = false) =>
  fetcher<SubscriptionGroups>('/api/subscriptions/group-options', { query: { search, limit, offset, for_catalog: forCatalog || undefined }, signal })
export const getProductSubscription = (uuid: string, signal: AbortSignal) =>
  fetcher<ProductSubscription>(`/api/subscriptions/${encodeURIComponent(uuid)}`, { signal })
export const patchProductSubscription = (uuid: string, data: ProductSubscriptionPatch) =>
  fetcher<ProductSubscription>(`/api/subscriptions/${encodeURIComponent(uuid)}`, { method: 'PATCH', body: data, retry: 0 })
export const getProductSubscriptionDevices = (uuid: string) => fetcher<ProductDeviceList>(`/api/subscriptions/${uuid}/devices`)
export const createProductSubscription = (data: ProductSubscriptionCreate) =>
  fetcher<ProductSubscription>('/api/subscriptions', { method: 'POST', body: data })
export const rotateSubscriptionAccess = (item: ProductSubscription) =>
  fetcher<SubscriptionLink>(`/api/subscriptions/${item.uuid}/rotate-access`, { method: 'POST' })
export const deleteProductSubscriptionDevice = ({ subscription, hwid }: { subscription: ProductSubscription; hwid: string }) =>
  fetcher(`/api/subscriptions/${subscription.uuid}/devices/${encodeURIComponent(hwid)}`, { method: 'DELETE' })
export const resetProductSubscriptionDevices = (item: ProductSubscription) =>
  fetcher(`/api/subscriptions/${item.uuid}/devices/reset`, { method: 'POST' })
export const batchProductSubscriptions = ({ action, uuids }: { action: SubscriptionBatchAction; uuids: string[] }) =>
  fetcher<SubscriptionBatchResult>(`/api/subscriptions/bulk/${action}`, { method: 'POST', body: { uuids } })
export const getProductSubscriptionLink = (item: ProductSubscription) =>
  fetcher<SubscriptionLink>(`/api/subscriptions/${item.uuid}/link`)
