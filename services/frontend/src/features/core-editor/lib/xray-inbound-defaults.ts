import type { Inbound } from '@waylane/xray-config-kit'
import { generateWireGuardKeyPair } from '@/entities/core-config'

/** xray-config-kit factory defaults tunnel/dokodemo `network` to tcp; editor default is tcp,udp. */
function applyTunnelEditorCreationDefaults(ib: Inbound): Inbound {
  if (ib.protocol !== 'tunnel' && ib.protocol !== 'dokodemo-door') return ib
  return { ...ib, network: 'tcp,udp' } as Inbound
}

export function isMixedLikeInboundProtocol(protocol: string): protocol is 'mixed' | 'socks' {
  return protocol === 'mixed' || protocol === 'socks'
}

export function isHttpInboundProtocol(protocol: string): protocol is 'http' {
  return protocol === 'http'
}

export function isWireguardInboundProtocol(protocol: string): protocol is 'wireguard' {
  return protocol === 'wireguard'
}

export function hasUserPassAccountsProtocol(protocol: string): protocol is 'http' | 'mixed' | 'socks' {
  return isHttpInboundProtocol(protocol) || isMixedLikeInboundProtocol(protocol)
}

/** Mixed/SOCKS editor defaults: switches start OFF in UI. */
function applyMixedLikeEditorCreationDefaults(ib: Inbound): Inbound {
  if (!isMixedLikeInboundProtocol(ib.protocol)) return ib
  return {
    ...ib,
    auth: 'noauth',
    udp: false,
    accounts: undefined,
    ip: typeof (ib as Record<string, unknown>).ip === 'string' ? ((ib as Record<string, unknown>).ip as string) : '127.0.0.1',
  } as Inbound
}

/** HTTP editor defaults: switches start OFF in UI. */
function applyHttpEditorCreationDefaults(ib: Inbound): Inbound {
  if (!isHttpInboundProtocol(ib.protocol)) return ib
  return {
    ...ib,
    allowTransparent: false,
    accounts: undefined,
  } as Inbound
}

/** TUN editor defaults: keep name/mtu, clear optional auto-filled lists/iface. */
function applyTunEditorCreationDefaults(ib: Inbound): Inbound {
  if (ib.protocol !== 'tun') return ib
  return {
    ...ib,
    gateway: undefined,
    dns: undefined,
    autoSystemRoutingTable: undefined,
    autoOutboundsInterface: undefined,
  } as Inbound
}

/** Only configure the interface here; the backend manages inbound peers. */
function applyWireguardEditorCreationDefaults(ib: Inbound): Inbound {
  if (ib.protocol !== 'wireguard') return ib
  return {
    ...ib,
    secretKey: '',
    publicKey: undefined,
    address: undefined,
    peers: [],
    noKernelTun: undefined,
  } as Inbound
}

/** When user switches protocol to wireguard, generate inbound secret key immediately. */
function applyWireguardGeneratedSecretOnCreate(ib: Inbound): Inbound {
  if (ib.protocol !== 'wireguard') return ib
  const currentSecret = typeof (ib as { secretKey?: unknown }).secretKey === 'string' ? String((ib as { secretKey?: unknown }).secretKey).trim() : ''
  if (currentSecret !== '') return ib
  const keyPair = generateWireGuardKeyPair()
  return { ...ib, secretKey: keyPair.privateKey } as Inbound
}

export function stripHysteriaInboundAuth(ib: Inbound): Inbound {
  if (ib.protocol !== 'hysteria' || ib.transport.type !== 'hysteria') return ib
  const nextTransport = { ...ib.transport } as Record<string, unknown>
  delete nextTransport.auth
  // Hysteria requires TLS — coerce legacy `none` security.
  const security = ib.security.type === 'none' ? { type: 'tls' as const, serverName: '' } : ib.security
  return {
    ...ib,
    clients: [],
    transport: nextTransport as typeof ib.transport,
    security,
  }
}

export function applyInboundEditorCreationDefaults(ib: Inbound): Inbound {
  return stripHysteriaInboundAuth(
    applyWireguardGeneratedSecretOnCreate(
      applyWireguardEditorCreationDefaults(applyTunEditorCreationDefaults(applyHttpEditorCreationDefaults(applyMixedLikeEditorCreationDefaults(applyTunnelEditorCreationDefaults(ib))))),
    ),
  )
}
