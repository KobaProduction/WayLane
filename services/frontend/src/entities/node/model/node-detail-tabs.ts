export const NODE_DETAIL_TABS = ['overview', 'core-logs', 'events'] as const
export type NodeDetailTab = typeof NODE_DETAIL_TABS[number]

export function validNodeDetailTab(value: string | null): NodeDetailTab {
  if (value === 'diagnostics') return 'events'
  return NODE_DETAIL_TABS.find(tab => tab === value) ?? 'overview'
}
