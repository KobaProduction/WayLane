export const SNIFFING_DEST_OVERRIDE_OPTIONS = ['http', 'tls', 'quic', 'fakedns'] as const

export function parseSniffingDestOverride(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(v => String(v).toLowerCase())
  if (typeof value !== 'string' || value.trim() === '') return []
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.map(v => String(v).toLowerCase()) : []
  } catch {
    return []
  }
}
