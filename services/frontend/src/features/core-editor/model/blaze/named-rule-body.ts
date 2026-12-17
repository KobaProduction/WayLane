/** A projection never contains the original match, document, or credentials. */
export type NamedRuleOwner = { name: string; scope?: 'inbounds' | 'routing' | 'rule_sets'; editable: boolean;
  rules: readonly { reference?: string; kind: string; index: number }[] }

export function ruleSetBodyId(id: string, name: string) {
  return 'blazecore-rule-body:' + encodeURIComponent(JSON.stringify([id, name]))
}

function reachesOwner(name: string, owner: string, graph: Map<string, NamedRuleOwner>, seen = new Set<string>()): boolean {
  if (name === owner) return true
  if (seen.has(name)) return false
  seen.add(name)
  const target = graph.get(name)
  if (!target?.editable) return true // Opaque bodies cannot prove an acyclic reference.
  return target.rules.some(row => row.reference !== undefined && reachesOwner(row.reference, owner, graph, seen))
}

export function referenceChoices(owner: NamedRuleOwner, owners: readonly NamedRuleOwner[]): string[] {
  const graph = new Map(owners.filter(item => item.scope).map(item => [item.name, item]))
  return owners.filter(item => item.scope === 'rule_sets' && !reachesOwner(item.name, owner.name, graph))
    .map(item => item.name)
}

export function referenceChange(owner: NamedRuleOwner, owners: readonly NamedRuleOwner[], position: string, reference: string) {
  if (!owners.includes(owner) || !owner.editable || (owner.scope !== 'rule_sets' && owner.scope !== 'routing')) return null
  const match = /^(insert|replace):(0|[1-9]\d*)$/.exec(position)
  if (!match || !referenceChoices(owner, owners).includes(reference)) return null
  const index = Number(match[2])
  if (!Number.isSafeInteger(index) || index > owner.rules.length) return null
  const base = { name: owner.name, scope: owner.scope, index, reference }
  if (match[1] === 'insert') {
    return owner.rules.length < 64 ? { ...base, operation: 'native_rule_insert_reference' as const } : null
  }
  const row = owner.rules[index]
  return row?.kind === 'reference' && row.reference !== reference
    ? { ...base, operation: 'native_rule_replace_reference' as const } : null
}
