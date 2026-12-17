import { getCoreEditorAdapter } from './core-editor-adapters'

const format = 'waylane.blazecore.protected.v2'
export const emptyProjection = JSON.stringify({ version: 1, inbounds: {} }, null, 2)

export function parseProjection(text: string) {
  try {
    const result = getCoreEditorAdapter('blazecore').parseDocument(JSON.parse(text))
    return result.ok ? result.model : null
  } catch { return null }
}

// Only replace REALITY targets in the selected projections. Other native sections
// (including named routing policies and outbounds) stay exactly as supplied.
export function updateRealityTargets(text: string, entries: string): string {
  const doc = JSON.parse(text)
  for (const item of JSON.parse(entries)) {
    if (item.protocol?.reality_targets && doc.inbounds?.[item.name]?.protocol) {
      doc.inbounds[item.name].protocol.reality_targets = item.protocol.reality_targets
    }
  }
  return JSON.stringify(doc, null, 2)
}

// Export only a server projection. The current draft may contain new secrets.
export function protectedFile(configId: string, revision: number, snapshot: string) {
  return JSON.stringify({ format, configId, revision, document: JSON.parse(snapshot) }, null, 2)
}

export function readProtectedFile(text: string, configId: string, revision: number): string | null {
  try {
    const file = JSON.parse(text)
    if (file?.format !== format || file.configId !== configId || file.revision !== revision) return null
    const result = getCoreEditorAdapter('blazecore').parseDocument(file.document)
    return result.ok ? JSON.stringify(result.model, null, 2) : null
  } catch { return null }
}

export function portableTemplate(snapshot: string): string {
  return JSON.stringify(JSON.parse(snapshot), (_key, value) =>
    value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, '$waylane_protected')
      ? 'REPLACE_WITH_VALUE' : value, 2)
}

class JsonPointerReader {
  private readonly tokens = /"(?:\\.|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:"]+/g
  private token: RegExpExecArray | null

  constructor(private readonly text: string, private readonly path: readonly string[]) {
    this.token = this.tokens.exec(text)
  }

  private advance() {
    this.token = this.tokens.exec(this.text)
  }

  private nextKey(opener: string, index: number) {
    if (opener !== '{') return String(index)
    const key = JSON.parse(this.token![0])
    this.advance()
    this.advance()
    return key
  }

  private scanContainer(opener: string, depth: number, matches: boolean) {
    let index = 0
    while (this.token && !['}', ']'].includes(this.token[0])) {
      const key = this.nextKey(opener, index++)
      const found = this.visit(depth + 1, matches && this.path[depth] === key)
      if (found !== null) return found
      if (!this.token || this.token[0] !== ',') break
      this.advance()
    }
    this.advance()
    return null
  }

  visit(depth = 0, matches = true): number | null {
    if (!this.token || depth > 64) return null
    if (matches && depth === this.path.length) return this.token.index
    const opener = this.token[0]
    this.advance()
    return opener === '{' || opener === '[' ? this.scanContainer(opener, depth, matches) : null
  }
}

/** Locate the value of an RFC 6901 pointer, including repeated keys in sibling objects. */
export function pointerOffset(text: string, pointer: string): number | null {
  const path = pointer.split('/').slice(1).map(token => token.replace(/~1/g, '/').replace(/~0/g, '~'))
  try {
    return new JsonPointerReader(text, path).visit()
  } catch {
    return null
  }
}
