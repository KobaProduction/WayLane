import { selectedAssignments, type NodeRegistration, type ServerAssignment } from '@/entities/node'

type Identity = Pick<NodeRegistration, 'display_name' | 'reported_ipv4' | 'reported_ipv6' | 'node_uuid'> & Partial<Pick<NodeRegistration, 'machine_metrics'>>

export function matchesServer(node: Identity, query: string, profiles?: readonly ServerAssignment[]) {
  const search = query.trim().toLowerCase()
  if (!search) return true
  const values = [node.display_name, node.node_uuid, node.reported_ipv4, node.reported_ipv6, ...(node.machine_metrics?.internal_ips ?? [])]
  for (const profile of selectedAssignments(profiles ?? [])) values.push(profile.name, profile.engine)
  return values.some(value => value?.toLowerCase().includes(search))
}
