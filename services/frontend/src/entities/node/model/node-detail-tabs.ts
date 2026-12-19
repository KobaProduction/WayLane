/** Keep existing deep links while grouping server operations under Settings. */
export const NODE_DETAIL_TABS = ['overview', 'cores', 'operations', 'core-versions', 'core-logs', 'xray', 'blazecore', 'tls', 'diagnostics'] as const
export type NodeDetailTab = typeof NODE_DETAIL_TABS[number]
export const NODE_PRIMARY_TABS = ['overview', 'operations', 'diagnostics'] as const
export function validNodeDetailTab(value: string | null): NodeDetailTab {
  if (value === 'registry') return 'cores'
  return NODE_DETAIL_TABS.find(tab => tab === value) ?? 'overview'
}
export function primaryNodeTab(tab: NodeDetailTab): typeof NODE_PRIMARY_TABS[number] {
  return tab === 'overview' || tab === 'diagnostics' ? tab : 'operations'
}
