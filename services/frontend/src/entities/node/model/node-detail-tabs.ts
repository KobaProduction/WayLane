/** Keep legacy deep links; only task-oriented sections appear in the primary navigation. */
export const NODE_DETAIL_TABS = ['overview', 'cores', 'operations', 'registry', 'core-versions', 'xray', 'blazecore', 'tls', 'diagnostics'] as const
export type NodeDetailTab = typeof NODE_DETAIL_TABS[number]
export const NODE_PRIMARY_TABS = ['overview', 'cores', 'operations', 'diagnostics'] as const
export function validNodeDetailTab(value: string | null): NodeDetailTab {
  return NODE_DETAIL_TABS.find(tab => tab === value) ?? 'overview'
}
export function primaryNodeTab(tab: NodeDetailTab): typeof NODE_PRIMARY_TABS[number] {
  if (tab === 'xray' || tab === 'blazecore' || tab === 'tls') return 'cores'
  if (tab === 'registry' || tab === 'core-versions') return 'operations'
  return tab
}
