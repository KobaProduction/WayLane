import type { Inbound } from '@waylane/xray-config-kit'

type RealityKeyMode = 'manual' | 'preset'

const REALITY_PRESET_FIELDS = new Set(['privateKey', 'publicKey', 'shortIds', 'shortId', 'mldsa65Seed', 'mldsa65Verify'])
const HYSTERIA_OWNED_TLS_FIELDS = new Set(['minVersion', 'maxVersion'])
const ECH_OWNED_TLS_FIELDS = new Set(['echServerKeys', 'echConfigList', 'echForceQuery'])

export function allowsInboundRealityKeyActions(mode: RealityKeyMode, presetId: string | undefined): boolean {
  return mode === 'manual' && !presetId
}

export function showInboundGenericSecurityField(
  type: string, key: string, protocol: Inbound['protocol'] | undefined, mode: RealityKeyMode, presetId: string | undefined,
): boolean {
  const managedReality = type === 'reality' && (mode === 'preset' || Boolean(presetId))
  if (managedReality && REALITY_PRESET_FIELDS.has(key)) return false
  if (protocol === 'masque' && key === 'alpn') return false
  if (type !== 'tls') return true
  if (protocol === 'hysteria' && HYSTERIA_OWNED_TLS_FIELDS.has(key)) return false
  return !ECH_OWNED_TLS_FIELDS.has(key)
}
