import type { EndpointSelection } from './endpoint-selection'

export type Direction = 'inbound' | 'outbound'

const CIPHERS: Record<string, string[]> = {
  vmess: ['any', 'aes-128-gcm', 'chacha20-poly1305'],
  shadowsocks: ['aes-128-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305'],
}

export function transportOptions(item: EndpointSelection, direction: Direction) {
  const create = item.name === undefined
  const outbound = direction === 'outbound'
  const tls = item.kind.startsWith('tls-')
  const base = item.kind.split('-').pop()!
  const shadow = item.kind.startsWith('shadowtls-')
  const webPath = item.kind.startsWith('ws-') || item.kind.startsWith('xhttp-')
  const named = base === 'naiveproxy' || (base === 'anytls' && !outbound)
  const udp = ['shadowsocks', 'snell', 'vmess', 'vless', 'socks', 'anytls'].includes(base)
  const ciphers = CIPHERS[base] ?? []
  const quic = base === 'tuic' || base === 'hysteria2'
  const pair = create && !outbound && (tls || quic)
  const id = ['tuic', 'vmess', 'vless'].includes(base)
  const user = ['http', 'socks'].includes(base)
  const password = !id || base === 'tuic'
  return { create, outbound, tls, shadow, webPath, named, udp, ciphers, quic, pair, id, user, password }
}

export function initialEndpoint(item: EndpointSelection, outbound: boolean) {
  return {
    name: item.name ?? '', address: item.address ?? (outbound ? '' : '127.0.0.1:18443'),
    cipher: '', udp: '', path: '', wrapper_password: '', username: '', password: '', uuid: '', sni: '', certificate: '', private_key: '',
  }
}

export type EndpointDraft = ReturnType<typeof initialEndpoint>
export type Transport = ReturnType<typeof transportOptions>
export type ChangeField = (field: keyof EndpointDraft, value: string) => void

export function minimumEndpointPort(outbound: boolean) {
  return outbound ? 1 : 1024
}

export function invalidEndpointAddress(address: string, outbound: boolean) {
  if (!address) return false
  const port = Number(address.split(':').pop())
  return !address.includes(':') || !Number.isInteger(port) || port < minimumEndpointPort(outbound) || port > 65535
}

function validEndpointCredentials(draft: EndpointDraft, mode: Transport) {
  if (mode.named && !draft.username || mode.id && !draft.uuid) return false
  if (mode.password && !mode.user && !draft.password) return false
  return !mode.user || !!draft.username === !!draft.password
}

export function validNewEndpoint(draft: EndpointDraft, mode: Transport) {
  if (!draft.address || mode.webPath && !draft.path.startsWith('/') || mode.shadow && !draft.wrapper_password) return false
  if (mode.tls && mode.outbound && !draft.sni) return false
  if (mode.pair && (!draft.certificate.trim() || !draft.private_key.trim())) return false
  return validEndpointCredentials(draft, mode)
}

export function endpointChange(draft: EndpointDraft, props: { item: EndpointSelection; direction: Direction }, create: boolean) {
  const mode = transportOptions(props.item, props.direction)
  const { udp, ...rest } = draft
  if (!mode.webPath) rest.path = ''
  if (!mode.shadow) rest.wrapper_password = ''
  if (!mode.tls && !mode.shadow && !mode.quic) rest.sni = ''
  const fields = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== ''))
  return {
    ...fields, ...(udp ? { udp_enabled: udp === 'on' } : {}),
    operation: 'endpoint_edit' as const, direction: props.direction, create, name: draft.name.trim(), protocol: props.item.kind,
  }
}
