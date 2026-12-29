// Node events are persisted as UTC.
const naiveUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/

export function nodeEventTimestamp(timestamp: string) {
  return Date.parse(naiveUtc.test(timestamp) ? timestamp + 'Z' : timestamp)
}
