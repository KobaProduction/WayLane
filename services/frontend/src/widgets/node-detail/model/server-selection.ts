import { confirmedRunning, confirmedStopped, NODE_CORES, nodeSupportsCore, selectedAssignments, type NodeRegistration, type ServerAssignment, type StandaloneCoreId } from '@/entities/node'
import { blazeDocumentTransport } from './blaze-node-profile'

export function supportsSelection(node: NodeRegistration, engine: StandaloneCoreId) {
  return nodeSupportsCore(node, engine) && (engine === 'xray' || blazeDocumentTransport(node.capabilities))
}

export function preferredEngine(node: NodeRegistration, rows: ServerAssignment[]) {
  return selectedAssignments(rows)[0]?.engine ?? NODE_CORES.find(core => supportsSelection(node, core.id))?.id ?? 'xray'
}

export function serverAction(engine: StandaloneCoreId, rows: ServerAssignment[]) {
  const other = selectedAssignments(rows).find(item => item.engine !== engine)
  const current = rows.find(item => item.engine === engine)
  if (other) return { action: other.action === 'stop' && other.runtime_status !== 'error' ? 'waiting' : 'stop', row: other } as const
  if (!current || confirmedStopped(current)) return { action: 'install', row: current } as const
  if (confirmedRunning(current)) return { action: 'apply', row: current } as const
  return { action: 'waiting', row: current } as const
}
