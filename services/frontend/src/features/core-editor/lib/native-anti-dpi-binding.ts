/** Typed form state for native BlazeCore manual Direct Anti-DPI bindings.
 * Do not interpret unknown imported map fields in the browser. The Backend
 * supplies a validated, redacted binding or null for unsupported records. */
export const TCP_PROTOCOL_BRANCHES = ['tls', 'http'] as const
export const UDP_PROTOCOL_BRANCHES = ['quic', 'discord', 'stun', 'wireguard', 'dtls'] as const
export type AntiDpiTransport = 'tcp' | 'udp'
export type ManualBranch = typeof TCP_PROTOCOL_BRANCHES[number] | typeof UDP_PROTOCOL_BRANCHES[number]
export type BranchChoice = '' | 'pass' | 'reject' | `profile:${string}`
export type NativeManualBinding = string | { tcp?: string | Record<string, unknown>; udp?: string | Record<string, unknown> }
export type ManualProfile = { name: string; transport: AntiDpiTransport | 'unknown' }
export type ManualBindingDraft = {
  tcp: string
  udp: string
  branches: Record<ManualBranch, BranchChoice>
  unmatched: Record<AntiDpiTransport, 'pass' | 'reject'>
}

export const protocolBranches = (transport: AntiDpiTransport): readonly ManualBranch[] =>
  transport === 'tcp' ? TCP_PROTOCOL_BRANCHES : UDP_PROTOCOL_BRANCHES

export function emptyManualBindingDraft(): ManualBindingDraft {
  return {
    tcp: '', udp: '',
    branches: { tls: '', http: '', quic: '', discord: '', stun: '', wireguard: '', dtls: '' },
    unmatched: { tcp: 'pass', udp: 'pass' },
  }
}

const TRANSPORTS = ['tcp', 'udp'] as const
type TransportBinding = Exclude<NativeManualBinding, string>
type BranchPayload = { branches: Record<string, unknown>; hasProfile: boolean }

function buildTransportBranches(draft: ManualBindingDraft, transport: AntiDpiTransport): BranchPayload {
  const branches: Record<string, unknown> = {}
  let hasProfile = false
  for (const branch of protocolBranches(transport)) {
    const choice = draft.branches[branch]
    if (!choice) continue
    if (choice.startsWith('profile:')) {
      branches[branch] = choice.slice('profile:'.length)
      hasProfile = true
    } else {
      branches[branch] = { action: choice }
    }
  }
  return { branches, hasProfile }
}

function buildTransportBinding(draft: ManualBindingDraft, transport: AntiDpiTransport) {
  const { branches, hasProfile } = buildTransportBranches(draft, transport)
  if (Object.keys(branches).length) {
    if (draft.unmatched[transport] === 'reject') branches.unmatched = 'reject'
    return { value: branches, hasProfile }
  }
  return { value: draft[transport], hasProfile: !!draft[transport] }
}

function simplifyManualBinding(binding: TransportBinding): NativeManualBinding {
  const value = binding.tcp ?? binding.udp
  return Object.keys(binding).length === 1 && typeof value === 'string' ? value : binding
}

export function buildManualBinding(draft: ManualBindingDraft): NativeManualBinding | null {
  const binding: TransportBinding = {}
  let hasProfile = false
  for (const transport of TRANSPORTS) {
    const encoded = buildTransportBinding(draft, transport)
    if (!encoded.value) continue
    binding[transport] = encoded.value
    if (encoded.hasProfile) hasProfile = true
  }
  return hasProfile ? simplifyManualBinding(binding) : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function matchesProfile(name: unknown, transport: AntiDpiTransport, profiles: readonly ManualProfile[]): name is string {
  return typeof name === 'string' && profiles.some(profile => profile.name === name && profile.transport === transport)
}

function decodeBranch(value: unknown, transport: AntiDpiTransport, profiles: readonly ManualProfile[]): BranchChoice | null {
  if (matchesProfile(value, transport, profiles)) return `profile:${value}`
  if (!isRecord(value) || Object.keys(value).length !== 1) return null
  return value.action === 'pass' || value.action === 'reject' ? value.action : null
}

function returnUnmatched(value: unknown): 'pass' | 'reject' | null {
  if (value === undefined) return 'pass'
  return value === 'pass' || value === 'reject' ? value : null
}

function loadBranches(draft: ManualBindingDraft, values: Record<string, unknown>, transport: AntiDpiTransport, profiles: readonly ManualProfile[]) {
  const allowed = protocolBranches(transport)
  if (Object.keys(values).some(key => key !== 'unmatched' && !allowed.includes(key as ManualBranch))) return false
  const unmatched = returnUnmatched(values.unmatched)
  if (unmatched === null) return false
  draft.unmatched[transport] = unmatched
  let found = false
  for (const branch of allowed) {
    if (values[branch] === undefined) continue
    const option = decodeBranch(values[branch], transport, profiles)
    if (!option) return false
    draft.branches[branch] = option
    found = true
  }
  return found
}

function loadManualTransport(draft: ManualBindingDraft, value: unknown, transport: AntiDpiTransport, profiles: readonly ManualProfile[]) {
  if (matchesProfile(value, transport, profiles)) {
    draft[transport] = value
    return true
  }
  return isRecord(value) && loadBranches(draft, value, transport, profiles)
}

function parseSingleProfile(binding: string, draft: ManualBindingDraft, profiles: readonly ManualProfile[]) {
  const transport = profiles.find(profile => profile.name === binding)?.transport
  if (transport !== 'tcp' && transport !== 'udp') return null
  return loadManualTransport(draft, binding, transport, profiles) ? draft : null
}

export function parseManualBinding(binding: NativeManualBinding | null, profiles: readonly ManualProfile[]): ManualBindingDraft | null {
  if (!binding) return null
  const draft = emptyManualBindingDraft()
  if (typeof binding === 'string') return parseSingleProfile(binding, draft, profiles)
  if (!isRecord(binding) || !Object.keys(binding).length || Object.keys(binding).some(key => key !== 'tcp' && key !== 'udp')) return null
  for (const transport of TRANSPORTS) {
    if (binding[transport] !== undefined && !loadManualTransport(draft, binding[transport], transport, profiles)) return null
  }
  return draft
}
