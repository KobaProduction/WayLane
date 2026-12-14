/** Native changes stay on the single Core Editor session until a revision-fenced Save. */
export type BlazeRouteChange = { name: string; mode: 'direct' | 'group'; group_name: string | null }
export type BlazeGroupChange = { name: string; strategy: 'selector' | 'round-robin'; default: string | null }

export type BlazeDocumentChanges = {
  routing: Record<string, BlazeRouteChange>
  groups: Record<string, BlazeGroupChange>
}

export const EMPTY_BLAZE_DOCUMENT_CHANGES: BlazeDocumentChanges = { routing: {}, groups: {} }

export function stageBlazeRoute(
  current: BlazeDocumentChanges, next: BlazeRouteChange, savedChoice: string,
): BlazeDocumentChanges {
  const expected = next.mode === 'direct' ? 'direct' : `group:${next.group_name}`
  const routing = { ...current.routing }
  if (expected === savedChoice) delete routing[next.name]
  else Object.defineProperty(routing, next.name, { value: next, enumerable: true, configurable: true, writable: true })
  return { ...current, routing }
}

export function stageBlazeGroup(
  current: BlazeDocumentChanges, next: BlazeGroupChange,
  saved: { strategy: string; default: string | null },
): BlazeDocumentChanges {
  const groups = { ...current.groups }
  if (next.strategy === saved.strategy &&
      (next.strategy !== 'selector' || next.default === saved.default)) delete groups[next.name]
  else Object.defineProperty(groups, next.name, { value: next, enumerable: true, configurable: true, writable: true })
  return { ...current, groups }
}

export function hasBlazeDocumentChanges(value: BlazeDocumentChanges): boolean {
  return Object.keys(value.routing).length !== 0 || Object.keys(value.groups).length !== 0
}

export function blazeEditorDocumentPayload(
  revision: number, name: string | null, changes: BlazeDocumentChanges,
  protectedEntries: Record<string, unknown>[] | null,
) {
  return {
    expected_revision: revision,
    ...(name === null ? {} : { name }),
    ...(protectedEntries === null ? {} : { protected_entries: protectedEntries }),
    routing_links: Object.values(changes.routing),
    group_policies: Object.values(changes.groups),
  }
}
