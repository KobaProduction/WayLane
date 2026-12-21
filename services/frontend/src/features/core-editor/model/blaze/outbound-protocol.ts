import { endpointProtocols } from '../endpoint-catalog'
import { streamProtocols, securityChoices, type StreamProtocol, type EndpointSelection } from './endpoint-selection'

type Endpoint = EndpointSelection['kind']
export type OutboundVariant = Endpoint | 'reality'

export const outboundProtocols = Object.keys(endpointProtocols) as (keyof typeof endpointProtocols)[]

export function outboundSelection(item: EndpointSelection, protocol: StreamProtocol | undefined,
  options: { transport: Endpoint; security: OutboundVariant }) {
  const variant = options.transport === protocol ? options.security : options.transport
  const kind = variant === 'reality' ? options.transport : variant
  return { selected: { ...item, kind }, reality: variant === 'reality' }
}

export function isStreamProtocol(kind: Endpoint): kind is StreamProtocol {
  return Object.prototype.hasOwnProperty.call(streamProtocols, kind)
}

export function outboundTransports(protocol: StreamProtocol) {
  const options: { value: Endpoint; label: string }[] = [
    { value: protocol, label: 'TCP' },
    { value: `ws-${protocol}`, label: 'WebSocket' },
  ]
  if (protocol === 'vless') options.push({ value: 'xhttp-vless', label: 'XHTTP' })
  return options
}

export function outboundSecurity(protocol: StreamProtocol, none: string, reality: boolean) {
  const options: { value: OutboundVariant; label: string }[] = securityChoices(protocol, none, reality)
  if (protocol !== 'vmess') options.push({ value: `shadowtls-${protocol}`, label: 'ShadowTLS' })
  return options
}
