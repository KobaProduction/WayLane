export const kinds = ['ip_cidr', 'domain', 'domain_suffix', 'subdomains', 'domain_keyword', 'all', 'any', 'not'] as const
export type ConditionKind = typeof kinds[number]
export type Condition = { kind: ConditionKind; text: string; children: Condition[] }

export function condition(kind: ConditionKind = 'domain'): Condition {
  return { kind, text: '', children: isGroup(kind) ? [condition()] : [] }
}

export function isGroup(kind: ConditionKind) {
  return kind === 'any' || kind === 'all' || kind === 'not'
}

export function matchLines(text: string) {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

// An incomplete replacement must never become an instruction to keep hidden values.
export function serializeCondition(node: Condition, depth = 0): unknown | null {
  if (depth > 8) return null
  if (!isGroup(node.kind)) {
    const lines = matchLines(node.text)
    if (!lines.length || lines.length > 16 || new Set(lines).size !== lines.length ||
      lines.some(line => line.length > 128 || (node.kind !== 'ip_cidr' && !/^[a-z0-9._-]+$/i.test(line)))) return null
    return lines
  }
  if (!node.children.length || node.children.length > (node.kind === 'not' ? 1 : 16)) return null
  const children = []
  for (const child of node.children) {
    const value = serializeCondition(child, depth + 1)
    if (value === null) return null
    children.push({ [child.kind]: value })
  }
  return node.kind === 'not' ? children[0] : children
}
