import { streamProtocols, type StreamProtocol, type EndpointSelection } from './endpoint-selection'
import type { RealityListener, XhttpListener } from './runtime-snapshots'

export type StreamEndpoint = StreamProtocol | `tls-${StreamProtocol}`
export type StreamVariant = StreamEndpoint | 'reality' | 'xhttp'
export type StreamSelection =
  | { kind: StreamEndpoint; item: Required<EndpointSelection> | 'new' }
  | { kind: 'reality'; item: RealityListener }
  | { kind: 'xhttp'; item: XhttpListener }

export function isStreamEndpoint(kind: string): kind is StreamEndpoint {
  return Object.prototype.hasOwnProperty.call(streamProtocols, kind.replace(/^tls-/, ''))
}

export function streamProtocol(kind: StreamVariant): StreamProtocol {
  if (kind === 'reality' || kind === 'xhttp') return 'vless'
  if (kind === 'vmess' || kind === 'tls-vmess') return 'vmess'
  return kind === 'trojan' || kind === 'tls-trojan' ? 'trojan' : 'vless'
}

export function streamSecurity(kind: StreamVariant) {
  if (kind === 'reality') return 'reality'
  return kind.startsWith('tls-') ? 'tls' : 'none'
}

export function listenerAddress(selection: StreamSelection) {
  const item = selection.item
  if (item === 'new') return { bindHost: '127.0.0.1', port: '18443' }
  if ('bind_host' in item) return { bindHost: item.bind_host, port: String(item.port) }
  const split = item.address.lastIndexOf(':')
  return { bindHost: item.address.slice(0, split), port: item.address.slice(split + 1) }
}
