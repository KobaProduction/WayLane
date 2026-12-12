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

export function buildManualBinding(draft: ManualBindingDraft): NativeManualBinding | null {
  const binding: { tcp?: string | Record<string, unknown>; udp?: string | Record<string, unknown> } = {}
  let hasProfile = false
  for (const transport of ['tcp', 'udp'] as const) {
    const branches: Record<string, unknown> = {}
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
    if (Object.keys(branches).length) {
      if (draft.unmatched[transport] === 'reject') branches.unmatched = 'reject'
      binding[transport] = branches
    } else if (draft[transport]) {
      binding[transport] = draft[transport]
      hasProfile = true
    }
  }
  if (!hasProfile) return null
  if (Object.keys(binding).length === 1) {
    const value = binding.tcp ?? binding.udp
    if (typeof value === 'string') return value
  }
  return binding
}

export function parseManualBinding(binding: NativeManualBinding | null, profiles: readonly ManualProfile[]): ManualBindingDraft | null {
  if (!binding) return null
  const draft = emptyManualBindingDraft()
  const validProfile = (name: unknown, transport: AntiDpiTransport) =>
    typeof name === 'string' && profiles.some(profile => profile.name === name && profile.transport === transport)
  const loadTransport = (value: unknown, transport: AntiDpiTransport): boolean => {
    if (typeof value === 'string') {
      if (!validProfile(value, transport)) return false
      draft[transport] = value
      return true
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const values = value as Record<string, unknown>
    const allowed = protocolBranches(transport)
    if (Object.keys(values).some(key => key !== 'unmatched' && !allowed.includes(key as ManualBranch))) return false
    if (values.unmatched !== undefined) {
      if (values.unmatched !== 'pass' && values.unmatched !== 'reject') return false
      draft.unmatched[transport] = values.unmatched
    }
    let found = false
    for (const branch of allowed) {
      const option = values[branch]
      if (option === undefined) continue
      found = true
      if (validProfile(option, transport)) draft.branches[branch] = `profile:${option}`
      else if (option && typeof option === 'object' && !Array.isArray(option)
        && Object.keys(option).length === 1 && (option as { action?: string }).action === 'pass') {
        draft.branches[branch] = 'pass'
      } else if (option && typeof option === 'object' && !Array.isArray(option)
        && Object.keys(option).length === 1 && (option as { action?: string }).action === 'reject') {
        draft.branches[branch] = 'reject'
      } else return false
    }
    return found
  }
  if (typeof binding === 'string') {
    const transport = profiles.find(profile => profile.name === binding)?.transport
    if (transport !== 'tcp' && transport !== 'udp') return null
    return loadTransport(binding, transport) ? draft : null
  }
  if (typeof binding !== 'object' || Array.isArray(binding) || !Object.keys(binding).length
    || Object.keys(binding).some(key => key !== 'tcp' && key !== 'udp')) return null
  for (const transport of ['tcp', 'udp'] as const) {
    if (binding[transport] !== undefined && !loadTransport(binding[transport], transport)) return null
  }
  return draft
}
