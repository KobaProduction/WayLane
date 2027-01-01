/** Native changes stay on the single Core Editor session until a revision-fenced Save. */
export type BlazeRouteChange = { name: string; mode: 'block' | 'direct' | 'group'; group_name: string | null }
export type BlazeGroupChange = { name: string; strategy: 'selector' | 'round-robin' | 'url-test'; default: string | null;
  url?: string; interval?: number; timeout?: number; tolerance?: number; lazy?: boolean }
export type BlazeRuleChange = { scope?: "routing" | "rule_sets" | "inbounds" } & (
  | { operation: 'native_rule_add'; name: string; kind: 'ip_cidr' | 'domain_keyword' | 'domain' | 'domain_suffix' | 'subdomains' | 'any' | 'all' | 'not';
      values: string[]; action: 'allow' | 'block'; destination: string | null; no_resolve?: boolean }
  | { operation: 'native_rule_replace'; name: string; index: number;
      kind: 'ip_cidr' | 'domain_keyword' | 'domain' | 'domain_suffix' | 'subdomains' | 'any' | 'all' | 'not'; values: string[]; action: 'allow' | 'block';
      destination: string | null; no_resolve?: boolean }
  | { operation: 'native_rule_retarget'; name: string; index: number;
      action: 'allow' | 'block'; destination: string | null; no_resolve?: boolean }
  | { operation: 'native_rule_insert_reference' | 'native_rule_replace_reference'; scope: 'routing' | 'rule_sets';
      name: string; index: number; reference: string }
  | { operation: 'native_rule_move'; name: string; index: number; to_index: number }
  | { operation: 'native_rule_fallback'; name: string; destination: string | null }
  | { operation: 'native_rule_remove'; name: string; index: number })

export type BlazeDnsChange =
  | { operation: 'scope_dns_set'; name: string; servers: string[] }
  | { operation: 'scope_dns_remove'; name: string }
  | { operation: 'listener_dns_set'; name: string; servers: string[] }
  | { operation: 'listener_dns_remove'; name: string }

type InboundEndpoint = Extract<BlazeEntryChange, { operation: 'endpoint_edit' }> & { direction: 'inbound' }
type TransportTarget = Extract<NativeInboundChange, { operation: 'reality_create' | 'xhttp_create' }> | InboundEndpoint

export type BlazeInboundChange = NativeInboundChange | InboundEndpoint
  | { operation: 'inbound_switch'; previous: string; name: string; target: TransportTarget; confirm_access_replacement?: true }

type NativeInboundChange =
  | { operation: 'hysteria2_create' | 'hysteria2_update'; name: string; address: string; udp_enabled: boolean;
      password?: string; certificate?: string; private_key?: string }
  | { operation: 'local_proxy_create'; name: string; kind: 'mixed' | 'socks' | 'http'; port: number; users: import('./proxy-accounts').ProxyEdit[] }
  | { operation: 'local_proxy_update'; name: string; port?: number; users?: import('./proxy-accounts').ProxyEdit[]; username?: string; password?: string }
  | { operation: 'xhttp_create'; name: string; bind_host: string; port: number; path: string }
  | { operation: 'xhttp_update'; name: string; bind_host: string; port: number; path: string }
  | { operation: 'wireguard_create'; name: string; bind_host: string; port: number; mtu: number; amnezia: {
      version: '3.1'; s1: number; s2: number; h1: number; h2: number; h3: number; h4: number,
    } | null; private_key: string; address: string; peer_public_key?: string; peer_allowed_ip?: string;
      peer_pre_shared_key?: string }
  | { operation: 'wireguard_update'; name: string; bind_host: string; port: number; mtu: number; amnezia: {
      version: '3.1'; s1: number; s2: number; h1: number; h2: number; h3: number; h4: number,
    } | null }
  | { operation: 'reality_create'; name: string; bind_host: string; port: number; sni: string; destination: string;
      private_key: string; short_id: string; vless_user_id?: string; managed_users?: boolean }
  | { operation: 'reality_update'; name: string; bind_host: string; port: number; managed_users?: boolean }
  | { operation: 'wireguard_peer_create'; name: string; public_key: string; allowed_ip: string; pre_shared_key?: string }
  | { operation: 'wireguard_peer_update'; name: string; index: number; allowed_ip: string;
      pre_shared_key?: string; clear_pre_shared_key?: boolean }
  | { operation: 'wireguard_peer_remove'; name: string; index: number }

export type BlazeNativeEntryChange = {
  operation: 'native_entry_remove'
  kind: 'listener' | 'group'
  name: string
}

export type PathChange = {
  operation: 'path_set' | 'path_remove'
  section: 'groups' | 'chains' | 'probes'
  create: boolean
  name: string
  members?: string[]
  strategy?: 'round-robin' | 'selector' | 'url-test'
  default?: string | null
  probe?: string | null
  url?: string
  interval?: number
  timeout?: number
  tolerance?: number
  lazy?: boolean
}

export type EntryRemoval = BlazeNativeEntryChange | {
  operation: 'path_remove'; section: PathChange['section']; name: string; create: false
}

export type BlazeEntryChange = BlazeNativeEntryChange | PathChange
  | { operation: 'reload_grace'; seconds: number | null }
  | { operation: 'rename_object'; kind: 'listener' | 'group'; name: string; new_name: string }
  | { operation: 'policy_unlink' | 'policy_create_set' | 'policy_copy' | 'policy_link' | 'policy_set' | 'policy_remove'
      section: 'routing' | 'rule_sets'; name: string; listener?: string; target?: string; references?: string[] }
  | { operation: 'import_document'; document: Record<string, unknown> }
  | { operation: 'restore_document'; revision: number }
  | { operation: 'endpoint_edit'; direction: 'inbound' | 'outbound'; create: boolean; name: string; protocol: string
      address?: string; username?: string; password?: string; uuid?: string; sni?: string; cipher?: string; path?: string; wrapper_password?: string; udp_enabled?: boolean; certificate?: string; private_key?: string }
  | { operation: 'reality_targets_update'; name: string; targets: unknown[] }

export type BlazePresetBindingChange =
  | { operation: 'preset_binding_attach'; block_id: string; expected_block_revision: number;
      pin: boolean; insertion_mode: 'append' | 'replace' | 'merge' | 'concat'; target_pointer?: string }
  | { operation: 'preset_binding_detach'; block_id: string }

export type BlazeEgressAmnezia = {
  version: '3.1'
  s1: number
  s2: number
  h1: number
  h2: number
  h3: number
  h4: number
}

export type BlazeEgressHopPayload =
  | { protocol: 'wireguard'; endpoint: string; private_key: string; peer_public_key: string;
      pre_shared_key?: string; address: string; allowed_ip: string; mtu: number; keepalive: number;
      amnezia: BlazeEgressAmnezia | null }
  | { protocol: 'reality'; endpoint: string; public_key: string; sni: string; user_id: string }

export type BlazeEgressHopPatch = {
  endpoint?: string
  private_key?: string
  peer_public_key?: string
  pre_shared_key?: string
  clear_pre_shared_key?: boolean
  tunnel_address?: string
  allowed_ip?: string
  mtu?: number
  keepalive?: number
  amnezia?: BlazeEgressAmnezia
  clear_amnezia?: boolean
  public_key?: string
  sni?: string
  user_id?: string
}

export type BlazeEgressChange =
  | { operation: 'egress_group_create'; name: string; path_name: string; hops: BlazeEgressHopPayload[] }
  | { operation: 'egress_path_create'; group_name: string; path_name: string; hops: BlazeEgressHopPayload[] }
  | { operation: 'egress_path_remove'; group_name: string; path_name: string }
  | { operation: 'egress_hop_insert'; group_name: string; path_name: string; position: number; hop: BlazeEgressHopPayload }
  | { operation: 'egress_hop_patch'; group_name: string; path_name: string; hop_index: number; changes: BlazeEgressHopPatch }
  | { operation: 'egress_hop_reorder'; group_name: string; path_name: string; from_index: number; to_index: number }
  | { operation: 'egress_hop_remove'; group_name: string; path_name: string; hop_index: number }

export type BlazeAntiDpiChange =
  | { operation: 'anti_dpi_profile_create'; name: string; strategy: string; options: Record<string, unknown> }
  | { operation: 'anti_dpi_profile_update'; name: string; strategy: string; options: Record<string, unknown> }
  | { operation: 'anti_dpi_profile_remove'; name: string }
  | { operation: 'anti_dpi_direct_create'; name: string; binding: string | Record<string, unknown> }
  | { operation: 'anti_dpi_direct_update'; name: string; binding: string | Record<string, unknown> }
  | { operation: 'anti_dpi_automatic_set'; inbound: string; target: string; profiles: string[];
      transport: 'https' | 'http3'; fallback?: string }
  | { operation: 'anti_dpi_automatic_remove'; inbound: string }

type BlazeJsonStep = ReturnType<typeof formChanges> & { native?: boolean; binding_count?: number; document: Record<string, unknown> }
export type BlazeDocumentChanges = {
  jsonSteps?: BlazeJsonStep[]
  inbounds: BlazeInboundChange[]
  egress: BlazeEgressChange[]
  antiDpi: BlazeAntiDpiChange[]
  presetBindings: BlazePresetBindingChange[]
  entries: BlazeEntryChange[]
  routing: Record<string, BlazeRouteChange>
  groups: Record<string, BlazeGroupChange>
  dns: Record<string, BlazeDnsChange>
  ruleChanges: BlazeRuleChange[]
}

export const EMPTY_BLAZE_DOCUMENT_CHANGES: BlazeDocumentChanges = {
  inbounds: [], egress: [], antiDpi: [], presetBindings: [], entries: [], routing: {}, groups: {}, dns: {}, ruleChanges: [],
}

function withoutRealityUpdates(entries: BlazeEntryChange[], name: string) {
  return entries.filter(item => item.operation !== 'reality_targets_update' || item.name !== name)
}

export function stageBlazeInbound(
  current: BlazeDocumentChanges, next: BlazeInboundChange,
): BlazeDocumentChanges {
  const entries = next.operation === 'inbound_switch' && next.previous === 'reality'
    ? withoutRealityUpdates(current.entries, next.name) : current.entries
  return { ...current, entries, inbounds: [...current.inbounds, next] }
}

export function stageBlazeEgress(
  current: BlazeDocumentChanges, next: BlazeEgressChange,
): BlazeDocumentChanges {
  return { ...current, egress: [...current.egress, next] }
}

export function stageBlazeAntiDpi(
  current: BlazeDocumentChanges, next: BlazeAntiDpiChange,
): BlazeDocumentChanges {
  return { ...current, antiDpi: [...current.antiDpi, next] }
}

export function stageBlazePresetBinding(
  current: BlazeDocumentChanges, next: BlazePresetBindingChange,
): BlazeDocumentChanges {
  return { ...current, presetBindings: [...current.presetBindings, next] }
}

export function stageBlazeEntry(
  current: BlazeDocumentChanges, next: BlazeEntryChange,
): BlazeDocumentChanges {
  if (next.operation === 'native_entry_remove' && next.kind === 'listener') {
    const entries = withoutRealityUpdates(current.entries, next.name)
    return { ...current, entries: [...entries, next] }
  }
  const entries = next.operation === 'reload_grace' ? current.entries.filter(item => item.operation !== 'reload_grace') : current.entries
  return { ...current, entries: [...entries, next] }
}

export function routingChoice<T extends { mode: string; group_name?: string | null }>({ mode, group_name }: T) {
  if (mode === 'group') return 'group:' + (group_name ?? '')
  return mode === 'direct' || mode === 'block' ? mode : ''
}

export function stageBlazeRoute(
  current: BlazeDocumentChanges, next: BlazeRouteChange, savedChoice = 'block',
): BlazeDocumentChanges {
  const expected = routingChoice(next)
  const routing = { ...current.routing }
  if (!current.jsonSteps?.length && expected === savedChoice) delete routing[next.name]
  else Object.defineProperty(routing, next.name, { value: next, enumerable: true, configurable: true, writable: true })
  return { ...current, routing }
}

export function stageBlazeGroup(
  current: BlazeDocumentChanges, next: BlazeGroupChange,
  saved: { strategy: string; default: string | null },
): BlazeDocumentChanges {
  const groups = { ...current.groups }
  if (!current.jsonSteps?.length && next.strategy === saved.strategy && next.strategy !== 'url-test' &&
      (next.strategy !== 'selector' || next.default === saved.default)) delete groups[next.name]
  else Object.defineProperty(groups, next.name, { value: next, enumerable: true, configurable: true, writable: true })
  return { ...current, groups }
}

export function stageBlazeRule(current: BlazeDocumentChanges, next: BlazeRuleChange): BlazeDocumentChanges {
  return { ...current, ruleChanges: [...current.ruleChanges, next] }
}

export function stageBlazeDns(current: BlazeDocumentChanges, next: BlazeDnsChange): BlazeDocumentChanges {
  return { ...current, dns: { ...current.dns, [next.operation.startsWith('scope_') ? 'scope:' + next.name : next.name]: next } }
}

export function hasBlazeDocumentChanges(value: BlazeDocumentChanges): boolean {
  return !!value.jsonSteps?.length || value.inbounds.length !== 0 || value.egress.length !== 0 || value.antiDpi.length !== 0 || value.presetBindings.length !== 0 || value.entries.length !== 0 ||
    Object.keys(value.routing).length !== 0 || Object.keys(value.groups).length !== 0 ||
    Object.keys(value.dns).length !== 0 || value.ruleChanges.length !== 0
}

function formChanges(changes: BlazeDocumentChanges) {
  return {
    inbound_changes: changes.inbounds,
    egress_changes: changes.egress,
    anti_dpi_changes: changes.antiDpi,
    entry_changes: changes.entries,
    routing_links: Object.values(changes.routing),
    group_policies: Object.values(changes.groups),
    dns_changes: Object.values(changes.dns),
    rule_changes: changes.ruleChanges,
  }
}

export function stageBlazeJson(changes: BlazeDocumentChanges, document: Record<string, unknown>, creating: boolean, native = false): BlazeDocumentChanges {
  if (creating && !hasBlazeDocumentChanges(changes)) {
    return stageBlazeEntry(changes, { operation: 'import_document', document })
  }
  const sources: BlazeEntryChange[] = changes.entries.filter(item =>
    item.operation === 'import_document' || item.operation === 'restore_document' || item.operation === 'rename_object')
  const step = {
    ...formChanges(changes), document,
    ...(native ? { native, binding_count: changes.presetBindings.length } : {}),
    entry_changes: changes.entries.filter(item => !sources.includes(item)),
  }
  return {
    ...EMPTY_BLAZE_DOCUMENT_CHANGES, entries: sources, presetBindings: changes.presetBindings,
    jsonSteps: [...(changes.jsonSteps ?? []), step],
  }
}

export function blazeEditorDocumentPayload(revision: number, name: string | null, changes: BlazeDocumentChanges) {
  return {
    expected_revision: revision,
    ...(name === null ? {} : { name }),
    ...formChanges(changes),
    preset_binding_changes: changes.presetBindings,
    ...(changes.jsonSteps?.length ? { json_steps: changes.jsonSteps } : {}),
  }
}
