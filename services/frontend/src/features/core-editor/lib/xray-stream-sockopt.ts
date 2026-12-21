import type { Inbound } from '@waylane/xray-config-kit'

export type SockoptJson = Record<string, unknown>

export function pruneHappyEyeballs(h: Record<string, unknown>): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {}
  if (typeof h.tryDelayMs === 'number' && Number.isFinite(h.tryDelayMs)) out.tryDelayMs = h.tryDelayMs
  if (typeof h.prioritizeIPv6 === 'boolean') out.prioritizeIPv6 = h.prioritizeIPv6
  if (typeof h.interleave === 'number' && Number.isFinite(h.interleave)) out.interleave = h.interleave
  if (typeof h.maxConcurrentTry === 'number' && Number.isFinite(h.maxConcurrentTry)) out.maxConcurrentTry = h.maxConcurrentTry
  return Object.keys(out).length > 0 ? out : undefined
}

function pruneSocketOption(key: string, value: unknown): unknown {
  if (value === undefined || value === null || value === '') return undefined
  if (key === 'happyEyeballs' && typeof value === 'object' && !Array.isArray(value)) {
    return pruneHappyEyeballs(value as SockoptJson)
  }
  if (key === 'customSockopt' && Array.isArray(value) && !value.length) return undefined
  return typeof value === 'number' && !Number.isFinite(value) ? undefined : value
}

/** Drop empty / unset sockopt keys before persisting. */
export function pruneSockoptObject(raw: SockoptJson | undefined): SockoptJson | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: SockoptJson = {}
  for (const [key, value] of Object.entries(raw)) {
    const kept = pruneSocketOption(key, value)
    if (kept !== undefined) out[key] = kept
  }
  return Object.keys(out).length ? out : undefined
}

// The chains editor owns dialerProxy, even when the remaining socket options are disabled.
export function editableSocketOptions(value: SockoptJson | undefined) {
  const options = { ...value }
  delete options.dialerProxy
  return pruneSockoptObject(options)
}

export function updateSocketOptions(current: SockoptJson | undefined, changes: SockoptJson | undefined) {
  return pruneSockoptObject({ ...changes, dialerProxy: current?.dialerProxy })
}

export function replaceInboundSockopt(inbound: Inbound, next: Record<string, unknown> | undefined): Inbound {
  const row = { ...(inbound as Record<string, unknown>) }
  const advanced = { ...(row.streamAdvanced as Record<string, unknown> | undefined) }
  const pruned = next === undefined ? undefined : pruneSockoptObject(next)
  if (pruned === undefined) delete advanced.sockopt
  else advanced.sockopt = pruned
  if (Object.keys(advanced).length === 0) delete row.streamAdvanced
  else row.streamAdvanced = advanced
  return row as Inbound
}
