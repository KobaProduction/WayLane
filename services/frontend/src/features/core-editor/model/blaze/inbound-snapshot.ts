import type { RefObject } from 'react'
import type { NativeInboundSnapshot } from './runtime-snapshots'

function emptyInboundSnapshot(revision: number): NativeInboundSnapshot {
  return { revision, proxies: [], xhttp: [], wireguard: [], wireguard_peers: [], reality: [], tls: [] }
}

type InboundRead = {
  read: () => Promise<NativeInboundSnapshot>; canEdit: boolean; sourceRevision: number; readSequence: RefObject<number>;
  setLoading: (next: boolean) => void; setError: (next: boolean) => void;
  setLoadedSnapshot: (next: NativeInboundSnapshot | null) => void;
}

export async function fetchInboundSnapshot({ read, canEdit, sourceRevision, readSequence, setLoading, setError, setLoadedSnapshot }: InboundRead) {
  const request = ++readSequence.current
  setLoading(true)
  setError(false)
  if (!canEdit) {
    // cores.read may see safe summary names, but typed editor projections require
    // cores.update. Never issue privileged private metadata queries for read-only roles.
    setLoadedSnapshot(emptyInboundSnapshot(sourceRevision))
    setLoading(false)
    return
  }
  try {
    const next = await read()
    if (request === readSequence.current) setLoadedSnapshot(next)
  } catch {
    if (request === readSequence.current) { setError(true); setLoadedSnapshot(null) }
  } finally { if (request === readSequence.current) setLoading(false) }
}
