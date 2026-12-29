import { inlineSection, isProfiledDirect } from '../../lib/egress-sections'
import type { NativeGroup, NativeInboundRoute } from '../../model/blaze/runtime-snapshots'

type Translate = (key: string) => string

export function routeTargetLabel(group: NativeGroup, tr: Translate) {
  if (isProfiledDirect(group)) return tr('antiDpiTitle')
  const section = inlineSection(group)
  if (section === 'chains') return tr('path_chains')
  if (section === 'balancers' || !group.protocols.length && group.editable_policy) return tr('path_groups')
  return group.protocols.join(' / ') || group.strategy
}

export function nativeRoutingDestination(item: NativeInboundRoute, groups: readonly NativeGroup[], tr: Translate): string {
  if (item.policy) return item.policy
  if (item.mode === 'block') return tr('nativeRuleBlock')
  if (item.mode === 'direct') return 'DIRECT'
  if (item.mode === 'unassigned') return tr('routeUnassigned')
  if (item.mode === 'custom') return tr('routeCustom')
  if (item.mode === 'anti-dpi-auto') return tr('routeAntiDpiAuto')
  const target = groups.find(group => group.name === item.group_name)
  return target ? `${target.name} · ${routeTargetLabel(target, tr)}` : `${tr('routeMissing')}: ${item.group_name ?? '—'}`
}

export { routingChoice as nativeRoutingChoice } from '../../lib/blaze-document-draft'

export function nativeRoutingUpdate(revision: number, choice: string, groups: readonly NativeGroup[]): {
  expected_revision: number
  mode: 'block' | 'direct' | 'group'
  group_name?: string
} | null {
  if (choice === 'direct' || choice === 'block') return { expected_revision: revision, mode: choice }
  const target = groups.find(group => `group:${group.name}` === choice)
  if (!target) return null
  return { expected_revision: revision, mode: 'group', group_name: target.name }
}
