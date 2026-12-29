import { endpointLabels } from '../model/blaze/endpoint-selection'
import type { NativeGroup, NativeRoutingGraph } from '../model/blaze/runtime-snapshots'

export type EgressSection = 'outbounds' | 'chains' | 'balancers'

export function isProfiledDirect(group: NativeGroup) {
  return group.strategy === 'anti-dpi Direct'
}

type Path = NativeGroup['paths'][number]

export function canInsertInto(path: Path, maxHops: number) {
  return path.hops.length < maxHops && path.hops.length > 0 &&
    path.hops.every(layers => layers[0] === 'wireguard' || layers[0] === 'reality')
}

export function groupControls(group: NativeGroup, canStage: boolean, limits: {
  protocols: readonly string[]; max_group_paths: number
} | null) {
  const edit = canStage && group.editable_policy
  const extend = edit && !!limits?.protocols.length
  return { edit, extend, addPath: extend && group.paths.length < limits.max_group_paths }
}

export function hopLabel(path: Path, index: number) {
  const layers = path.hops[index]
  if (layers[0] === 'wireguard') return path.amnezia?.[index] ? 'AmneziaWG 3.1' : 'WireGuard'
  if (layers[0] === 'reality' && layers[1] === 'vless') return 'VLESS · REALITY'
  return layers.map(name => name.toUpperCase()).join(' / ')
}

export function egressLabels(group: NativeGroup) {
  if (group.endpoint) return [endpointLabels[group.endpoint]]
  if (!group.paths.length) return group.protocols.map(p => p.toUpperCase())
  return group.paths.map(path => path.hops.map((_, index) => hopLabel(path, index)).join(' → ')).filter(Boolean)
}

export function singleTunnel(group: NativeGroup) {
  const [path] = group.paths
  if (!group.editable_policy || group.paths.length !== 1 || path.hops.length !== 1 || inlineSection(group) !== 'outbounds') return
  const protocol = path.hops[0][0]
  if (protocol !== 'wireguard' && protocol !== 'reality') return
  return { groupName: group.name, pathName: path.member, hopIndex: 0, protocol, amnezia: path.amnezia?.[0] } as const
}

export function inlineSection(group: NativeGroup): EgressSection {
  if (group.strategy === 'chain') return 'chains'
  if (group.paths.length > 1 || group.members.length > 1 || group.probe_configured) return 'balancers'
  if (group.paths.some(path => path.hops.length > 1)) return 'chains'
  return 'outbounds'
}

// Both the managed BlazeCore seed and the Xray projection own this reserved exit.
export const managedDirect: NativeGroup = {
  name: 'direct', strategy: 'direct', protocols: ['direct'], default: null,
  paths: [], members: [], editable_policy: false,
}

// Named groups appear in both inventories. Only the path editor understands their references.
export function egressRows(graph: NativeRoutingGraph, section: EgressSection) {
  const named = new Set(graph.paths?.filter(path => path.section === 'groups').map(path => path.name))
  const rows = graph.groups.filter(group => !named.has(group.name) && inlineSection(group) === section)
  return section === 'outbounds' && !rows.some(row => row.name === managedDirect.name) ? [...rows, managedDirect] : rows
}

export function routingTargets(graph: NativeRoutingGraph): NativeRoutingGraph {
  const chains = (graph.paths ?? []).filter(path => path.section === 'chains')
  return { ...graph, groups: [...graph.groups, ...chains.map(path => ({
    name: path.name, strategy: 'chain', protocols: [], default: null,
    members: path.members ?? [], editable_policy: false, paths: [],
  }))] }
}
