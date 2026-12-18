import type { BalancerDetails, BalancerInput, BalancerStrategy } from '@/shared/api/generated'

export type BalancerDraft = Required<BalancerInput>

export function balancerDraft(item?: BalancerDetails): BalancerDraft {
  return {
    name: item?.name ?? '', host_ids: [...(item?.host_ids ?? [])], strategy: item?.strategy ?? 'roundRobin',
    probe_interval: item?.probe_interval ?? 60, hide_members: item ? !!item.hide_members : true,
    is_disabled: !!item?.is_disabled,
  }
}

export function probesHosts(strategy: BalancerStrategy) {
  return strategy === 'leastPing' || strategy === 'leastLoad'
}

export function balancerPayload(draft: BalancerDraft): BalancerInput | null {
  const name = draft.name.trim()
  const count = new Set(draft.host_ids).size
  if (!name || name.length > 120 || count !== draft.host_ids.length || count < 2 || count > 32) return null
  const interval = draft.probe_interval
  const validInterval = Number.isInteger(interval) && interval >= 30 && interval <= 3600
  if (probesHosts(draft.strategy) && !validInterval) return null
  return { ...draft, name, probe_interval: validInterval ? interval : 60 }
}

export function selectMember(ids: number[], id: number, checked: boolean) {
  if (!checked) return ids.filter(member => member !== id)
  return ids.includes(id) || ids.length >= 32 ? ids : [...ids, id]
}