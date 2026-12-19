import { $fetch } from '@/shared/api/http'
import { getErrorStatus } from '@/shared/lib/error-utils'
import type { NodeRegistration } from '../model/node-registry-types'

export async function readNodeRegistration(uuid: string, signal: AbortSignal): Promise<NodeRegistration | null> {
  try {
    const node = await $fetch<NodeRegistration>('/api/node-registry/nodes/' + encodeURIComponent(uuid), { signal, retry: 0 })
    if (!node || node.node_uuid !== uuid) throw new Error('Unmatched node registration')
    return node
  } catch (reason) {
    if (getErrorStatus(reason) === 404) return null
    throw reason
  }
}
