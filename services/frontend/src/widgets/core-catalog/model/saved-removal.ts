export type AssignedNode = { node_uuid: string; display_name: string }
type Inventory = { items: AssignedNode[]; count: number }
export type RemovalGuard =
  | { state: 'forbidden' | 'loading' | 'unavailable' | 'unassigned' }
  | { state: 'assigned'; nodes: AssignedNode[] }

export function savedRemovalGuard(canRead: boolean, pending: boolean, data?: Inventory): RemovalGuard {
  if (!canRead) return { state: 'forbidden' }
  if (pending) return { state: 'loading' }
  if (!Array.isArray(data?.items) || data.count !== data.items.length) return { state: 'unavailable' }
  if (!data.items.every(node => node && typeof node.node_uuid === 'string' && node.node_uuid && typeof node.display_name === 'string')) {
    return { state: 'unavailable' }
  }
  return data.count ? { state: 'assigned', nodes: data.items } : { state: 'unassigned' }
}

export type SavedAssignments = Inventory
