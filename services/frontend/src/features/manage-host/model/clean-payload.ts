const omitEntry = Symbol('omitHostPayloadEntry')

function omitEmptyProperty(key: string, value: unknown) {
  return key !== 'header' && (value === null || value === undefined || value === '')
}

function cleanStructuredValue(value: object | null) {
  if (Array.isArray(value)) return value.length ? value : omitEntry
  const nested = cleanPayload(value)
  return Object.keys(nested).length ? nested : omitEntry
}

function cleanProperty(key: string, value: unknown): unknown | typeof omitEntry {
  if (key === 'priority' || typeof value === 'boolean') return value
  if (omitEmptyProperty(key, value)) return omitEntry
  return typeof value === 'object' ? cleanStructuredValue(value) : value
}

export function cleanPayload(data: any): any {
  const cleaned: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(data)) {
    const next = cleanProperty(key, value)
    if (next !== omitEntry) cleaned[key] = next
  }
  return cleaned
}
