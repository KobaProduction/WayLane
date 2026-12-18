import type { NodeReleaseOperation } from '@/entities/node'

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
  return previous && previous.generation > next.generation ? previous : next
}
