export type PolicyReferenceDirection = -1 | 1

type PolicyReferenceShape = {
  section: 'routing' | 'rule_sets'
  count: number
  references: readonly string[]
}

export function canEditNamedPolicyReferences(policy?: PolicyReferenceShape): boolean {
  return !policy || (policy.section === 'routing' && Array.isArray(policy.references) &&
    policy.count === policy.references.length && policy.references.every(reference => typeof reference === 'string'))
}

export function canUseNamedPolicyDraft(editable: boolean, openedRevision: number | undefined, currentRevision: number): boolean {
  return editable && Number.isSafeInteger(currentRevision) && currentRevision > 0 && openedRevision === currentRevision
}

export function namedPolicyReferencePatch(
  usable: boolean, operation: string, policy: PolicyReferenceShape | undefined, references: readonly string[],
): { references?: string[] } {
  if (!usable || operation !== 'policy_set' || !canEditNamedPolicyReferences(policy)) return {}
  return { references: [...references] }
}

export function canMovePolicyReference(
  length: number, index: number, direction: PolicyReferenceDirection, disabled: boolean,
): boolean {
  if (disabled || !Number.isSafeInteger(index) || index < 0 || index >= length) return false
  if (direction === -1) return index > 0
  return direction === 1 && index < length - 1
}

export function movePolicyReference(
  references: readonly string[], index: number, direction: PolicyReferenceDirection, disabled: boolean,
) {
  if (!canMovePolicyReference(references.length, index, direction, disabled)) return null
  const destination = index + direction
  const ordered = [...references]
  const moved = ordered[index]
  ordered[index] = ordered[destination]
  ordered[destination] = moved
  const focusDirection = canMovePolicyReference(ordered.length, destination, direction, false) ? direction : direction === -1 ? 1 : -1
  return { ordered, moved, destination, focusDirection }
}
