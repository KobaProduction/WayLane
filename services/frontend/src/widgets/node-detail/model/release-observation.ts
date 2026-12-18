import { nodeOperationIsActive, type NodeReleaseOperation } from '@/entities/node'

/** One token per Node, so a late reply cannot replace a newer read or clear its result. */
export function createReleaseObservationTracker() {
  const latest = new Map<string, number>()
  return (uuid: string) => {
    const sequence = (latest.get(uuid) ?? 0) + 1
    latest.set(uuid, sequence)
    return () => latest.get(uuid) === sequence
  }
}

export function preferNewerReleaseObservation(previous: NodeReleaseOperation | undefined, next: NodeReleaseOperation) {
  if (!previous || next.generation > previous.generation) return next
  if (next.generation < previous.generation || previous.operation_id !== next.operation_id) return previous
  const wasTerminal = previous.status !== 'idle' && !nodeOperationIsActive(previous.status)
  if (wasTerminal && nodeOperationIsActive(next.status)) return previous
  const before = Date.parse(previous.updated_at ?? '')
  const after = Date.parse(next.updated_at ?? '')
  return after < before ? previous : next
}
