/** Native changes stay on the single Core Editor session until a revision-fenced Save. */
export type BlazeRouteChange = { name: string; mode: 'direct' | 'group'; group_name: string | null }
export type BlazeGroupChange = { name: string; strategy: 'selector' | 'round-robin'; default: string | null }

export type BlazeInboundChange =
  | { operation: 'local_proxy_create'; name: string; kind: 'mixed' | 'socks'; port: number; username: string; password: string }
  | { operation: 'local_proxy_update'; name: string; port?: number; username?: string; password?: string }
  | { operation: 'xhttp_create'; name: string; bind_host: string; port: number; path: string }
  | { operation: 'xhttp_update'; name: string; bind_host: string; port: number; path: string }
  | { operation: 'wireguard_create'; name: string; bind_host: string; port: number; mtu: number; amnezia: {
      version: '3.1'; s1: number; s2: number; h1: number; h2: number; h3: number; h4: number,
    } | null; private_key: string; address: string; peer_public_key: string; peer_allowed_ip: string;
      peer_pre_shared_key?: string }
  | { operation: 'wireguard_update'; name: string; bind_host: string; port: number; mtu: number; amnezia: {
      version: '3.1'; s1: number; s2: number; h1: number; h2: number; h3: number; h4: number,
    } | null }
  | { operation: 'reality_create'; name: string; bind_host: string; port: number; sni: string; destination: string;
      private_key: string; short_id: string; vless_user_id: string }
  | { operation: 'reality_update'; name: string; bind_host: string; port: number }

export type BlazeDocumentChanges = {
  inbounds: BlazeInboundChange[]
  routing: Record<string, BlazeRouteChange>
  groups: Record<string, BlazeGroupChange>
}

export const EMPTY_BLAZE_DOCUMENT_CHANGES: BlazeDocumentChanges = { inbounds: [], routing: {}, groups: {} }

export function stageBlazeInbound(
  current: BlazeDocumentChanges, next: BlazeInboundChange,
): BlazeDocumentChanges {
  return { ...current, inbounds: [...current.inbounds, next] }
}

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
  return value.inbounds.length !== 0 ||
    Object.keys(value.routing).length !== 0 || Object.keys(value.groups).length !== 0
}

export function blazeEditorDocumentPayload(
  revision: number, name: string | null, changes: BlazeDocumentChanges,
  protectedEntries: Record<string, unknown>[] | null,
) {
  return {
    expected_revision: revision,
    ...(name === null ? {} : { name }),
    ...(protectedEntries === null ? {} : { protected_entries: protectedEntries }),
    inbound_changes: changes.inbounds,
    routing_links: Object.values(changes.routing),
    group_policies: Object.values(changes.groups),
  }
}
