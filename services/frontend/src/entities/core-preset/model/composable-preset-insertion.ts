/** Whole-value protected references: JSON AST edits only, no regex substitution. */
export type PresetInsertion = 'replace' | 'merge' | 'concat'
export type ProtectedReference =
  | { kind: 'block'; id: string; revision: number | null }
  | { kind: 'tls'; id: string; revision: number | null }

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const forbidden = new Set(['__proto__', 'prototype', 'constructor'])
const nativeNamedRoots = new Set(['inbounds', 'outbounds', 'groups', 'certificates'])

export function presetReference(ref: ProtectedReference): string {
  if (!uuid.test(ref.id)) throw new Error('Invalid preset reference ID')
  return `%preset:${ref.kind}:${ref.id}${ref.revision !== null ? `@${ref.revision}` : ''}%`
}

/** A TLS resource materializes only in the trusted Backend on Core admission. */
export function presetWholeValue(ref: ProtectedReference): unknown {
  if (ref.kind === 'block') return presetReference(ref)
  const prefix = presetReference(ref).slice(0, -1)
  return { certificate: `${prefix}:certificate%`, private_key: `${prefix}:private_key%` }
}

/** RFC 6901 JSON Pointer. Empty pointer targets the whole document. */
function pointerTokens(pointer: string): string[] {
  if (pointer === '') return []
  if (!pointer.startsWith('/')) throw new Error('Use an absolute JSON Pointer, e.g. /tls')
  const segments = pointer.slice(1).split('/')
  if (segments.length > 12) throw new Error('JSON Pointer is too deep')
  return segments.map(segment => {
    if (/~(?![01])/.test(segment)) throw new Error('Invalid JSON Pointer escape')
    const decoded = segment.replace(/~1/g, '/').replace(/~0/g, '~')
    if (!decoded || forbidden.has(decoded)) throw new Error('Reserved or empty JSON Pointer segment')
    return decoded
  })
}

/** Safe target syntax for attaching a protected block to saved Native JSON. */
export function validNativePresetPointer(pointer: string): boolean {
  if (pointer.length > 256) return false
  try {
    const tokens = pointerTokens(pointer)
    const [root, name] = tokens
    return root !== undefined && (/^(?:0|[1-9]\d*)$/.test(root) || (name !== undefined && nativeNamedRoots.has(root)))
  } catch { return false }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function insertNode(current: unknown, next: unknown, mode: PresetInsertion): unknown {
  if (mode === 'replace') return next
  if (mode === 'merge') {
    if (!isRecord(current) || (isRecord(next) === false && typeof next !== 'string')) {
      throw new Error('Merge requires an object or protected reference')
    }
    if (Object.keys(current).length === 0) return next
    return { $merge: [current, next] }
  }
  if (!Array.isArray(current) || typeof next !== 'string') {
    throw new Error('Concat requires an array and a block reference')
  }
  return current.length ? { $concat: [current, next] } : next
}

function arrayPointerIndex(parent: unknown[], token: string) {
  const index = Number(token)
  if (!/^(0|[1-9]\d*)$/.test(token) || index >= parent.length) throw new Error('JSON Pointer array index is out of range')
  return index
}

function pointerParent(parent: unknown, token: string): unknown {
  if (Array.isArray(parent)) return parent[arrayPointerIndex(parent, token)]
  if (!isRecord(parent)) throw new Error('JSON Pointer traverses a scalar')
  if (!Object.prototype.hasOwnProperty.call(parent, token)) throw new Error('JSON Pointer parent does not exist')
  return parent[token]
}

function updatePointer(parent: unknown, token: string, next: unknown, mode: PresetInsertion) {
  if (Array.isArray(parent)) {
    const index = arrayPointerIndex(parent, token)
    parent[index] = insertNode(parent[index], next, mode)
    return
  }
  if (!isRecord(parent)) throw new Error('JSON Pointer parent is not an object')
  if (!Object.prototype.hasOwnProperty.call(parent, token) && mode !== 'replace') throw new Error('Layer target does not exist')
  parent[token] = insertNode(parent[token], next, mode)
}

function parsePresetDocument(document: string): unknown {
  try {
    return JSON.parse(document)
  } catch {
    throw new Error('Fix JSON syntax before inserting a protected reference')
  }
}

/** Replace, layer or concatenate a whole typed JSON node at a specific path. */
export function insertPresetAtPointer(document: string, ref: ProtectedReference,
                                      mode: PresetInsertion, pointer = ''): string {
  const value = parsePresetDocument(document)
  const tokens = pointerTokens(pointer)
  const next = presetWholeValue(ref)
  if (ref.kind === 'tls' && mode === 'concat') throw new Error('TLS bundle cannot be concatenated as a list')
  if (!tokens.length) return JSON.stringify(insertNode(value, next, mode), null, 2)
  if (value === null || typeof value !== 'object') throw new Error('JSON Pointer requires a document container')
  const cloned = JSON.parse(JSON.stringify(value)) as unknown
  const parent = tokens.slice(0, -1).reduce(pointerParent, cloned)
  updatePointer(parent, tokens[tokens.length - 1], next, mode)
  return JSON.stringify(cloned, null, 2)
}
