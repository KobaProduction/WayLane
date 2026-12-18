import { type Subscription } from '@/entities/subscription'
import type { ProductSubscriptionPatch } from './product-subscriptions'

export type SubscriptionEditDraft = { groups: number[]; expiresAt: string; traffic: string; devices: string }

function localMinute(value: string) {
  const instant = new Date(value)
  return new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

export function subscriptionEditDraft(item: Subscription): SubscriptionEditDraft {
  return {
    groups: item.group_ids,
    expiresAt: item.expire_at ? localMinute(item.expire_at) : '',
    traffic: item.traffic_limit == null ? '' : String(item.traffic_limit),
    devices: item.device_limit == null ? '' : String(item.device_limit),
  }
}

function sameGroups(left: number[], right: number[]) {
  return left.length === right.length && left.every(id => right.includes(id))
}

export function subscriptionPatch(
  version: string, initial: SubscriptionEditDraft, next: SubscriptionEditDraft,
): ProductSubscriptionPatch {
  const patch: ProductSubscriptionPatch = { expected_version: version }
  if (!sameGroups(initial.groups, next.groups)) patch.group_ids = next.groups
  if (initial.expiresAt !== next.expiresAt) patch.expire_at = next.expiresAt ? new Date(next.expiresAt).toISOString() : null
  if (initial.traffic !== next.traffic) patch.traffic_limit = next.traffic === '' ? null : Number(next.traffic)
  if (initial.devices !== next.devices) patch.device_limit = next.devices === '' ? null : Number(next.devices)
  return patch
}

export function isSubscriptionDraftChanged(initial: SubscriptionEditDraft, next: SubscriptionEditDraft) {
  return !sameGroups(initial.groups, next.groups) || initial.expiresAt !== next.expiresAt ||
    initial.traffic !== next.traffic || initial.devices !== next.devices
}

export function validSubscriptionLimit(value: string) {
  return value === '' || (/^\d+$/.test(value) && Number.isSafeInteger(Number(value)))
}

export function subscriptionErrorStatus(error: unknown) {
  return typeof error === 'object' && error && 'statusCode' in error ? error.statusCode : null
}

export function safeSubscriptionDetail(error: unknown) {
  if (![400, 403, 404].includes(Number(subscriptionErrorStatus(error)))) return ''
  const data = typeof error === 'object' && error && 'data' in error ? error.data : null
  const detail = typeof data === 'object' && data && 'detail' in data ? data.detail : null
  return typeof detail === 'string' && detail.length <= 180 ? detail : ''
}
