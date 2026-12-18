export const endpointLabels = {
  'tls-anytls': 'AnyTLS / TLS', 'tls-naiveproxy': 'NaiveProxy / TLS', snell: 'Snell',
  'ws-vless': 'VLESS / WebSocket', 'ws-vmess': 'VMess / WebSocket', 'ws-trojan': 'Trojan / WebSocket',
  'xhttp-vless': 'VLESS / XHTTP', 'shadowtls-vless': 'VLESS / ShadowTLS', 'shadowtls-trojan': 'Trojan / ShadowTLS',
  'tls-vless': 'VLESS / TLS', 'tls-vmess': 'VMess / TLS', 'tls-trojan': 'Trojan / TLS',
  tuic: 'TUIC', shadowsocks: 'Shadowsocks', http: 'HTTP', vmess: 'VMess', vless: 'VLESS',
  trojan: 'Trojan', socks: 'SOCKS5', hysteria2: 'Hysteria2',
}
export type EndpointSelection = { kind: keyof typeof endpointLabels; name?: string; address?: string }
