export type XrayRawTab = 'all' | 'inbounds' | 'outbounds' | 'routing'

type RawRead =
  | { ok: true; parsed: unknown }
  | { ok: false; reason: 'syntax'; message: string }
  | { ok: false; reason: 'object' | 'array' }

export function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readXrayRawTab(text: string, tab: XrayRawTab): RawRead {
  try {
    const parsed: unknown = JSON.parse(text)
    if (tab === 'all' && !isJsonRecord(parsed)) return { ok: false, reason: 'object' }
    if (tab !== 'all' && !Array.isArray(parsed)) return { ok: false, reason: 'array' }
    return { ok: true, parsed }
  } catch (error) {
    return { ok: false, reason: 'syntax', message: error instanceof Error ? error.message : 'Invalid JSON' }
  }
}

export function mergeXrayRawSection(
  full: Record<string, unknown>, tab: Exclude<XrayRawTab, 'all'>, rows: unknown[],
): Record<string, unknown> {
  if (tab === 'routing') {
    const routing = isJsonRecord(full.routing) ? full.routing : {}
    return { ...full, routing: { ...routing, rules: rows } }
  }
  return { ...full, [tab]: rows }
}
