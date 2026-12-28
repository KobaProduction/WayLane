import { type Subscription } from '@/entities/subscription'
import type { ProductSubscriptionPatch } from './product-subscriptions'

export type SubscriptionEditDraft = { note: string; groups: number[]; expiresAt: string; traffic: string; devices: string }

const mebibyte = 1024 ** 2
const gibibyte = 1024 ** 3
const tebibyte = 1024 ** 4

export const trafficUnits = [
  { label: 'subscriptionOperator.units.mebibytes', scale: mebibyte },
  { label: 'subscriptionOperator.units.gibibytes', scale: gibibyte },
  { label: 'subscriptionOperator.units.tebibytes', scale: tebibyte },
]

export function trafficLimitInput(traffic: string) {
  const bytes = Number(traffic)
  const scale = bytes >= tebibyte ? tebibyte : bytes > 0 && bytes < gibibyte ? mebibyte : gibibyte
  // Keep old byte-level quotas editable without exponential notation or loss of precision.
  const value = traffic ? (bytes / scale).toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 }) : ''
  return { scale, value }
}

export function trafficLimitBytes(text: string, scale: number) {
  if (!text) return ''
  if (!/^\d+([.,]\d+)?$/.test(text)) return 'invalid'
  const bytes = Math.round(Number(text.replace(',', '.')) * scale)
  if (!Number.isSafeInteger(bytes) || (bytes === 0 && /[1-9]/.test(text))) return 'invalid'
  return String(bytes)
}

function localMinute(value: string) {
  const instant = new Date(value)
  return new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

export function subscriptionEditDraft(item: Subscription): SubscriptionEditDraft {
  return {
    note: item.note ?? '',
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
  if (initial.note.trim() !== next.note.trim()) patch.note = next.note.trim() || null
  if (!sameGroups(initial.groups, next.groups)) patch.group_ids = next.groups
  if (initial.expiresAt !== next.expiresAt) patch.expire_at = next.expiresAt ? new Date(next.expiresAt).toISOString() : null
  if (initial.traffic !== next.traffic) patch.traffic_limit = next.traffic === '' ? null : Number(next.traffic)
  if (initial.devices !== next.devices) patch.device_limit = next.devices === '' ? null : Number(next.devices)
  return patch
}

export function isSubscriptionDraftChanged(initial: SubscriptionEditDraft, next: SubscriptionEditDraft) {
  return initial.note.trim() !== next.note.trim() || !sameGroups(initial.groups, next.groups) || initial.expiresAt !== next.expiresAt ||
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
