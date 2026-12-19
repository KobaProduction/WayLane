import type { NodeRegistration } from './node-registry-types'

export const NODE_CORES = [
  { id: 'xray', name: 'Xray', capability: 'xray.protobuf.binary', protocols: 'VLESS, VMess, Trojan…' },
  { id: 'blazecore', name: 'BlazeCore', capability: 'blazecore.private-socks.v1', protocols: 'VLESS, VMess, Trojan · TLS' },
] as const
export type StandaloneCoreId = typeof NODE_CORES[number]['id']

export function nodeSupportsCore(node: NodeRegistration, coreId: StandaloneCoreId): boolean {
  const match = NODE_CORES.find(core => core.id === coreId)
  return Boolean(match && node.capabilities.includes(match.capability))
}
