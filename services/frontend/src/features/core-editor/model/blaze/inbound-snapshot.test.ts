import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchInboundSnapshot } from './inbound-snapshot'
import type { NativeInboundSnapshot } from './runtime-snapshots'

test('Read-only mode clears privileged inbounds and ignores earlier authorized responses', async () => {
  const snapshots: (NativeInboundSnapshot | null)[] = []
  const loading: boolean[] = []
  let requests = 0
  const options = {
    readSequence: { current: 0 }, sourceRevision: 7,
    setLoading: (next: boolean) => loading.push(next),
    setError: (error: boolean) => assert.equal(error, false),
    setLoadedSnapshot: (snapshot: NativeInboundSnapshot | null) => snapshots.push(snapshot),
    read: async () => {
      requests++
      return { revision: 6, proxies: [], xhttp: [], wireguard: [], wireguard_peers: [], reality: [], tls: [] }
    },
  }
  const earlier = fetchInboundSnapshot({ ...options, canEdit: true })
  await fetchInboundSnapshot({ ...options, canEdit: false })
  await earlier
  assert.equal(requests, 1)
  assert.deepEqual(snapshots, [{ revision: 7, proxies: [], xhttp: [], wireguard: [], wireguard_peers: [], reality: [], tls: [] }])
  assert.deepEqual(loading, [true, true, false])
})
