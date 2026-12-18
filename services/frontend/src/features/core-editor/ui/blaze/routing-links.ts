import type { NativeGroup, NativeInboundRoute } from '../../model/blaze/runtime-snapshots'

export function nativeRoutingDestination(item: NativeInboundRoute, groups: readonly NativeGroup[],
                                         automaticLabel = 'AUTO Anti-DPI · DIRECT'): string {
  if (item.policy) return item.policy
  if (item.mode === 'direct') return 'DIRECT'
  if (item.mode === 'unassigned') return 'Маршрут не указан'
  if (item.mode === 'custom') return 'Сложное правило'
  if (item.mode === 'anti-dpi-auto') return automaticLabel
  const target = groups.find(group => group.name === item.group_name)
  return target ? `${target.name} · ${target.protocols.join(' / ') || target.strategy}` : `Нет группы: ${item.group_name ?? '—'}`
}

export function nativeRoutingChoice(item: NativeInboundRoute): string {
  if (item.mode === 'group') return `group:${item.group_name ?? ''}`
  if (item.mode === 'direct') return 'direct'
  return '' // Unassigned and managed automatic routes must never be treated as editable DIRECT.
}

export function nativeRoutingUpdate(revision: number, choice: string, groups: readonly NativeGroup[]): {
  expected_revision: number
  mode: 'direct' | 'group'
  group_name?: string
} | null {
  if (choice === 'direct') return { expected_revision: revision, mode: 'direct' }
  const target = groups.find(group => `group:${group.name}` === choice)
  if (!target) return null
  return { expected_revision: revision, mode: 'group', group_name: target.name }
}
