const suffix = ' (v1)'
const nameLimit = 128

export function suggestBlankBlazeCoreName(sourceName: string) {
  const clean = sourceName.trim()
  return clean ? clean.slice(0, nameLimit - suffix.length).trimEnd() + suffix : ''
}

/** Create a separate JSON v1 document; no legacy identity, contents or assignment is copied. */
export function blankBlazeCoreBody(name: string) {
  return { name: name.trim(), editor_format: 'json-v1' as const }
}
