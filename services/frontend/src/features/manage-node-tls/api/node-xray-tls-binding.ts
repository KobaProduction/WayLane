import type { AgentTLSBindingInput } from '@/shared/api/generated'
import { $fetch } from '@/shared/api/http'
import type { AgentTLSBinding } from '../model/node-tls-binding'

function nodeXrayTlsPath(uuid: string): string {
  return '/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/xray/tls'
}

export function readNodeXrayTlsBindings(uuid: string) {
  return $fetch<{ bindings: AgentTLSBinding[] }>(nodeXrayTlsPath(uuid))
}

export function bindNodeXrayTlsPreset(uuid: string, inboundTag: string, presetId: string, generation: number) {
  const body: AgentTLSBindingInput = { preset_id: presetId, expected_generation: generation }
  return $fetch(nodeXrayTlsPath(uuid) + '/' + encodeURIComponent(inboundTag), { method: 'PUT', body })
}
