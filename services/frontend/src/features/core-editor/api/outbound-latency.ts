import type { ServerAssignment } from '@/entities/node'
import { $fetch } from '@/shared/api/http'
import { checkedMeasurements, type Measurement } from '../model/outbound-latency'

export async function testOutbounds(target: ServerAssignment, tags: string[], timeout: number,
  signal: AbortSignal, report: (rows: Measurement[]) => void) {
  const rows: Measurement[] = []
  for (let index = 0; index < tags.length; index += 4) {
    signal.throwIfAborted()
    const batch = tags.slice(index, index + 4)
    const result = await $fetch<Measurement[]>('/api/node-registry/nodes/' + target.node_uuid + '/runtime/latency', {
      method: 'POST', signal, retry: 0, timeout: 45000,
      body: { engine: target.engine, expected_generation: target.generation, config_id: target.config_id,
        source_revision: target.engine === 'xray' ? target.profile_revision : target.source_config_revision,
        tags: batch, timeout },
    })
    signal.throwIfAborted()
    rows.push(...checkedMeasurements(batch, result))
    report([...rows])
  }
}
