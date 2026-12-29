/** Shorten only the displayed text. Callers keep the original ID for actions and lookup. */
export function compactIdentifier(value: string) {
  return value.length > 9 ? value.slice(0, 4) + '…' + value.slice(-4) : value
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

/** Some chart and select labels contain either a display name or a UUID. */
export function compactUuidLabel(label: string) {
  return uuid.test(label) ? compactIdentifier(label) : label
}
