import { type Subscription } from '@/entities/subscription'
import type { ProductSubscriptionPatch } from './product-subscriptions'

type Snapshot = Pick<Subscription, 'uuid' | 'managed' | 'edit_version' | 'group_ids'>

export function groupMembershipChange(item: Snapshot, uuid: string, group: number, assign: boolean): ProductSubscriptionPatch | null {
  if (item.uuid !== uuid || item.managed || !item.edit_version || item.group_ids.includes(group) === assign) return null
  const groups = assign ? [...item.group_ids, group] : item.group_ids.filter(id => id !== group)
  return groups.length ? { expected_version: item.edit_version, group_ids: groups } : null
}
