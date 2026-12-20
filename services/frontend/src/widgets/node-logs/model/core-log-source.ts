import { confirmedRunning, type ServerAssignment } from '@/entities/node'

type DirectoryNode = { node_uuid: string; display_name: string; status: string }

export function coreLogSources(nodes: readonly DirectoryNode[], assignments?: Map<string, ServerAssignment[]>) {
  return nodes.flatMap(node => {
    if (node.status !== 'approved') return []
    const rows = assignments?.get(node.node_uuid) ?? []
    return rows.filter(confirmedRunning).map(row => ({
      row, node: node.display_name, key: node.node_uuid + '/' + row.engine,
    }))
  })
}

export function currentLogSource(sources: ReturnType<typeof coreLogSources>, uuid: string, engine: string | null) {
  const local = sources.filter(item => item.row.node_uuid === uuid)
  return local.find(item => item.row.engine === engine) ?? local[0]
}
