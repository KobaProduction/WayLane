import { endpointProtocols, streamProtocols, type StreamProtocol } from '../endpoint-catalog'
export { streamProtocols, type StreamProtocol }

export function securityChoices(protocol: StreamProtocol, none: string, reality = true) {
  const values = [{ value: protocol, label: none }, { value: `tls-${protocol}` as const, label: 'TLS' }]
  return protocol === 'vless' && reality ? [...values, { value: 'reality' as const, label: 'REALITY' }] : values
}

export const endpointLabels = {
  ...endpointProtocols,
  'ws-vless': streamProtocols.vless + ' / WebSocket', 'ws-vmess': streamProtocols.vmess + ' / WebSocket',
  'ws-trojan': streamProtocols.trojan + ' / WebSocket', 'xhttp-vless': streamProtocols.vless + ' / XHTTP',
  'shadowtls-vless': streamProtocols.vless + ' / ShadowTLS', 'shadowtls-trojan': streamProtocols.trojan + ' / ShadowTLS',
  'tls-vless': streamProtocols.vless + ' / TLS', 'tls-vmess': streamProtocols.vmess + ' / TLS', 'tls-trojan': streamProtocols.trojan + ' / TLS',
}
export type EndpointSelection = { kind: keyof typeof endpointLabels; name?: string; address?: string }
