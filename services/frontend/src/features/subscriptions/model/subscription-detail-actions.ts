import { type Subscription } from '@/entities/subscription'
import type { SingleSubscriptionAction } from './product-subscriptions'

type DetailRights = { canUpdate: boolean; canResetUsage: boolean; canReissue: boolean }

export function subscriptionDetailRights({ allowed_actions = [] }: Pick<Subscription, 'allowed_actions'>) {
  return {
    canUpdate: allowed_actions.includes('subscriptions.update'),
    canResetUsage: allowed_actions.includes('subscriptions.reset_usage'),
    canReissue: allowed_actions.includes('subscriptions.revoke_sub'),
    canReadDevices: allowed_actions.includes('hwids.read'),
    canManageDevices: allowed_actions.includes('hwids.delete'),
  }
}

const statusAction = new Map<string, 'enable' | 'disable'>([
  ['active', 'disable'], ['disabled', 'enable'], ['on_hold', 'disable'], ['limited', 'disable'], ['expired', 'disable'],
])

export function detailActionOptions(item: Pick<Subscription, 'managed' | 'technical_status'>, rights: DetailRights) {
  const options: SingleSubscriptionAction[] = []
  const toggle = item.technical_status && statusAction.get(item.technical_status)
  if (!item.managed && rights.canUpdate && toggle) options.push(toggle)
  if (!item.managed && rights.canResetUsage) options.push('reset_usage')
  if (rights.canReissue) options.push('reissue')
  return options
}

export function singleActionSelection({ uuid, action }: { uuid: string; action: SingleSubscriptionAction }) {
  return { action, uuids: [uuid] }
}
