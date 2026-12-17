export type Settings = { excludedNodes: number[]; excludedSubscriptions: string[]; colors: Record<string, string> }
export type Direction = 'total' | 'upload' | 'download'
export const palette = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#be185d', '#ca8a04', '#64748b', '#0d9488']
export const asDate = (d: Date) => d.toISOString().slice(0, 10)
export function loadSettings(): Settings {
  try {
    const x = JSON.parse(localStorage.getItem('waylane:analytics-view') || '{}') as Partial<Settings>
    return { excludedNodes: x.excludedNodes || [], excludedSubscriptions: x.excludedSubscriptions || [], colors: x.colors || {} }
  } catch { return { excludedNodes: [], excludedSubscriptions: [], colors: {} } }
}
