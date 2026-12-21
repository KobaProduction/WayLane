export const streamProtocols = { vless: 'VLESS', vmess: 'VMess', trojan: 'Trojan' } as const
export type StreamProtocol = keyof typeof streamProtocols

export const streamOptions = (Object.keys(streamProtocols) as StreamProtocol[]).map(value => ({
  value, label: streamProtocols[value],
}))

export const endpointProtocols = {
  ...streamProtocols, shadowsocks: 'Shadowsocks', socks: 'SOCKS5', http: 'HTTP',
  snell: 'Snell', tuic: 'TUIC', hysteria2: 'Hysteria2', 'tls-anytls': 'AnyTLS', 'tls-naiveproxy': 'NaiveProxy',
} as const

const labels: Readonly<Record<string, string>> = {
  ...endpointProtocols, mixed: 'Mixed', wireguard: 'WireGuard', hysteria: 'Hysteria', masque: 'MASQUE',
  tunnel: 'Tunnel', tun: 'TUN', dns: 'DNS', loopback: 'Loopback',
  direct: 'Freedom', freedom: 'Freedom', block: 'Blackhole', blackhole: 'Blackhole',
}

export function protocolLabel(value: string) {
  return Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : value
}

export type ProtocolAction = {
  value: string
  label?: string
  disabled?: boolean
  create: () => void
}

const order = Object.keys(labels)
function rank(value: string) {
  const index = order.indexOf(value)
  return index < 0 ? order.length : index
}

export function orderedProtocols<T extends { value: string; label?: string }>(actions: readonly T[]) {
  return actions.map(action => ({ ...action, label: action.label ?? protocolLabel(action.value) }))
    .sort((a, b) => rank(a.value) - rank(b.value))
}

export type EndpointSummary = {
  name: string
  protocols: readonly string[]
  address?: string
  detail?: string
  usage?: number
  searchAliases?: string
}

export function endpointSearchText(row: EndpointSummary) {
  return [row.name, ...row.protocols, row.address, row.detail, row.searchAliases].filter(Boolean).join(' ')
}
