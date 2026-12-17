/** Safe projection only. Never transfer BlazeCore native chain credentials to the browser. */
export type NativeGroup = {
  endpoint?: import('./endpoint-dialog').EndpointSelection['kind']
  name: string
  strategy: string
  protocols: string[]
  default: string | null
  members: string[]
  editable_policy: boolean
  probe_configured?: boolean
  paths: Array<{ member: string; hops: string[][] }>
}
export type NativeInboundRoute = {
  policy?: string
  name: string
  protocol: string
  editable: boolean
  mode: 'direct' | 'group' | 'unassigned' | 'custom' | 'anti-dpi-auto'
  group_name: string | null
  missing_group: boolean
}
export type NamedPolicy = { name: string; section: 'routing' | 'rule_sets'; count: number; body_editable?: boolean
  references: string[]; used_by: string[]; target: string | null }
export type NamedPath = Omit<import('../../lib/blaze-document-draft').PathChange, 'create' | 'operation' | 'url'> & {
  used_by: string[]
  editable: boolean
}
export type NativeRoutingGraph = {
  paths?: NamedPath[]
  dependencies?: import('./native-entry-remove-dialog').EntryDependencies
   policies?: NamedPolicy[]; id: string; revision: number; inbounds: NativeInboundRoute[]; groups: NativeGroup[] }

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
