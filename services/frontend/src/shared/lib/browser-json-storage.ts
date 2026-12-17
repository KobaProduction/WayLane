/** Best-effort JSON for nonessential browser caches. The caller owns the schema and key. */
export function readBestEffortLocalJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export function writeBestEffortLocalJson(key: string, value: object): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // An unavailable or full cache must not fail the operation that produced this value.
  }
}
