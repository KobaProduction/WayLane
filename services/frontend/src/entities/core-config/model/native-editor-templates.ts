/** Native BlazeCore samples, never production credentials or network defaults. */
export const NATIVE_TEMPLATE_TYPES = [
  'reality-server', 'hysteria2-server', 'wireguard-server', 'amneziawg-server',
  'wireguard-client', 'amneziawg-client', 'round-robin', 'selector', 'url-test', 'multi-hop',
] as const

export type NativeTemplateType = typeof NATIVE_TEMPLATE_TYPES[number]
type Entry = Record<string, unknown>

const REPLACE_PRIVATE = 'REPLACE_WITH_BASE64_PRIVATE_KEY'
const REPLACE_PUBLIC = 'REPLACE_WITH_BASE64_PEER_PUBLIC_KEY'
const REPLACE_USER = 'REPLACE_WITH_VLESS_UUID'

type AllocateName = (base: string) => string

function nameAllocator(existing: Entry[]): AllocateName {
  const used = new Set(existing.map(entry => entry.name ?? entry.pem ?? entry.client_group).filter(
    (name): name is string => typeof name === 'string',
  ))
  return (base: string) => {
    let candidate = base
    for (let suffix = 2; used.has(candidate); suffix++) candidate = base + '-' + suffix
    used.add(candidate)
    return candidate
  }
}

const route = () => [{
  conditions: { any_destination: true }, action: 'allow',
  client_chain: { protocol: { type: 'direct' } },
}]

function wireguardProtocol(client: boolean, obfuscated: boolean, name: AllocateName): Entry {
  const amnezia = { version: '3.1', s1: 12, s2: 24, h1: 101, h2: 201, h3: 301, h4: 401 }
  const protocol: Entry = client ? {
    type: 'wireguard', traffic: 'raw_ip', private_key: REPLACE_PRIVATE,
    public_key: REPLACE_PUBLIC, addresses: ['10.77.0.2/32'],
    allowed_ips: ['0.0.0.0/0', '::/0'], mtu: 1408, persistent_keepalive: 25,
  } : {
    type: 'wireguard', traffic: 'raw_ip', wireguard_name: name(obfuscated ? 'awg-site' : 'wg-site'),
    private_key: REPLACE_PRIVATE, addresses: ['10.77.0.1/32'], mtu: 1408,
    peers: [{ public_key: REPLACE_PUBLIC, allowed_ips: ['10.77.0.2/32', '192.168.10.0/24'] }],
  }
  if (obfuscated) protocol.amnezia = amnezia
  return protocol
}

const upstreams = () => [
  { chain: [{ name: 'edge-a', address: 'edge-a.example.org:1080', protocol: { type: 'socks' } }] },
  { chain: [{ name: 'edge-b', address: 'edge-b.example.org:1080', protocol: { type: 'socks' } }] },
]

function realityServer(name: AllocateName): Entry[] {
  return [{
    name: name('reality-entry'), address: '0.0.0.0:24443',
    protocol: {
      type: 'tls', reality_targets: {
        'example.org': {
          private_key: REPLACE_PRIVATE, short_ids: ['0123456789abcdef'],
          dest: 'example.org:443', protocol: { type: 'vless', user_id: REPLACE_USER, udp_enabled: true },
        },
      },
    },
    rules: route(),
  }]
}

function hysteriaServer(name: AllocateName): Entry[] {
  const cert = name('hysteria-cert')
  const key = name('hysteria-key')
  return [
    { pem: cert, data: 'REPLACE_WITH_PEM_CERTIFICATE' },
    { pem: key, data: 'REPLACE_WITH_PEM_PRIVATE_KEY' },
    {
      name: name('hysteria-entry'), address: '0.0.0.0:24444',
      transport: 'quic', quic_settings: { cert, key, alpn_protocols: ['h3'] },
      protocol: { type: 'hysteria2', password: 'REPLACE_WITH_STRONG_PASSWORD', udp_enabled: true },
      rules: route(),
    },
  ]
}

function wireguardServer(name: AllocateName, obfuscated: boolean): Entry[] {
  return [{
    name: name(obfuscated ? 'awg-listener' : 'wg-listener'),
    address: '0.0.0.0:51820', protocol: wireguardProtocol(false, obfuscated, name),
    rules: [{ masks: ['10.77.0.0/24', '192.168.10.0/24'], action: 'allow' }],
  }]
}

function wireguardClient(name: AllocateName, obfuscated: boolean): Entry[] {
  return [{
    client_group: name(obfuscated ? 'awg-egress' : 'wg-egress'),
    client_chains: [{
      chain: [{
        address: 'vpn.example.org:51820',
        protocol: wireguardProtocol(true, obfuscated, name),
      }],
    }],
  }]
}

function roundRobinPool(name: AllocateName): Entry[] {
  return [{ client_group: name('route-pool'), type: 'round-robin', client_chains: upstreams() }]
}

function selectorPool(name: AllocateName): Entry[] {
  return [{
    client_group: name('route-selector'), type: 'selector', default: 'edge-a',
    client_chains: upstreams(),
  }]
}

function urlTestPool(name: AllocateName): Entry[] {
  return [{
    client_group: name('route-url-test'), type: 'url-test',
    url: 'https://probe.example.org/generate_204', interval: 300, timeout: 5000,
    tolerance: 50, lazy: true, client_chains: upstreams(),
  }]
}

function multiHopGroup(name: AllocateName): Entry[] {
  return [{
    client_group: name('route-multi-hop'), client_chains: [{
      chain: [
        { address: 'relay.example.org:1080', protocol: { type: 'socks' } },
        { address: 'exit.example.org:443', protocol: {
          type: 'reality', public_key: REPLACE_PUBLIC, sni_hostname: 'example.org',
          protocol: { type: 'vless', user_id: REPLACE_USER },
        } },
      ],
    }],
  }]
}

const templates: Record<NativeTemplateType, (name: AllocateName) => Entry[]> = {
  'reality-server': realityServer,
  'hysteria2-server': hysteriaServer,
  'wireguard-server': name => wireguardServer(name, false),
  'amneziawg-server': name => wireguardServer(name, true),
  'wireguard-client': name => wireguardClient(name, false),
  'amneziawg-client': name => wireguardClient(name, true),
  'round-robin': roundRobinPool,
  'selector': selectorPool,
  'url-test': urlTestPool,
  'multi-hop': multiHopGroup,
}

export function nativeTemplateEntries(kind: NativeTemplateType, existing: Entry[]): Entry[] {
  return templates[kind](nameAllocator(existing))
}

export function appendNativeTemplate(entries: Entry[], type: NativeTemplateType): Entry[] | null {
  const additions = nativeTemplateEntries(type, entries)
  return entries.length + additions.length > 32 ? null : [...entries, ...additions]
}
