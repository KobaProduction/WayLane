export const nodeOperationStatuses = ['idle', 'pending', 'queued', 'running', 'succeeded', 'failed', 'rolled_back'] as const
export type NodeOperationStatus = typeof nodeOperationStatuses[number]
export type NodeOperationAction = 'update' | 'reconnect'

export type NodeReleaseOperation = {
  node_uuid: string
  operation_id: string | null
  generation: number
  action: NodeOperationAction | null
  image: string | null
  previous_image: string | null
  status: NodeOperationStatus
  phase: string | null
  progress: number | null
  error_code: string | null
  updated_at: string | null
}

type NodeOperationTarget = { uuid: string; expectedGeneration: number }
export type NodeOperationIntent = NodeOperationTarget & (
  { action: 'update'; image: string } | { action: 'reconnect' }
)

export function nodeOperationIsActive(status: NodeOperationStatus | undefined) {
  return status === 'pending' || status === 'queued' || status === 'running'
}

export function prepareNodeOperation(uuid: string, operation: NodeReleaseOperation | undefined,
  action: NodeOperationAction, image: string): NodeOperationIntent | null {
  if (!operation || operation.node_uuid !== uuid || nodeOperationIsActive(operation.status)) return null
  if (!Number.isSafeInteger(operation.generation) || operation.generation < 0) return null
  const fence = { uuid, expectedGeneration: operation.generation }
  if (action === 'update') return image ? { ...fence, action, image } : null
  return { ...fence, action }
}

export function nodeOperationCanConfirm(intent: NodeOperationIntent, operation: NodeReleaseOperation | undefined) {
  return operation?.node_uuid === intent.uuid && operation.generation === intent.expectedGeneration &&
    !nodeOperationIsActive(operation.status)
}
