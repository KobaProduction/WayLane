
import { arrayMove } from '@dnd-kit/sortable'
import type { Dns, NameServer, Profile } from '@waylane/xray-config-kit'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useForm, type UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { remapIndexAfterArrayMove } from '../lib/remap-index-after-move'
import { useCoreEditorStore } from './core-editor-store'
import { useSectionHeaderAddPulseEffect, type SectionHeaderAddPulse } from './use-section-header-add-pulse'
import { useXrayPersistModifyGuard } from './use-xray-persist-modify-guard'

/** Kit-supported global DNS query strategies. `UseSystem` is intentionally absent (see {@link Dns}). */
export const QUERY_STRATEGY_OPTIONS = ['UseIP', 'UseIPv4', 'UseIPv6'] as const
export type QueryStrategy = (typeof QUERY_STRATEGY_OPTIONS)[number]
export const QUERY_STRATEGY_INHERIT = '__inherit'

export type DnsServerEntry = string | NameServer

export interface ServerFormValues {
  address: string
  port: string
  tag: string
  domains: string[]
  expectedIPs: string[]
  skipFallback: boolean
  queryStrategy: QueryStrategy | typeof QUERY_STRATEGY_INHERIT
}

export interface HostFormValues {
  domain: string
  addresses: string[]
}

type DialogMode = 'add' | 'edit'

export interface XrayDnsSectionProps {
  headerAddPulse?: SectionHeaderAddPulse
  headerAddEpoch?: number
}

function defaultDns(): Dns {
  return { servers: [] }
}

function mergeDnsPatch(dns: Dns, patch: Partial<Dns>): Dns {
  const next = { ...(dns as unknown as Record<string, unknown>) }
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  return next as unknown as Dns
}

function blankServerForm(address = ''): ServerFormValues {
  return { address, port: '', tag: '', domains: [], expectedIPs: [], skipFallback: false, queryStrategy: QUERY_STRATEGY_INHERIT }
}

export function entryToForm(entry: DnsServerEntry | null): ServerFormValues {
  if (entry == null || typeof entry === 'string') return blankServerForm(entry ?? '')
  return {
    address: entry.address ?? '',
    port: entry.port !== undefined && entry.port !== null ? String(entry.port) : '',
    tag: entry.tag ?? '',
    domains: entry.domains ? [...entry.domains] : [],
    expectedIPs: entry.expectedIPs ? [...entry.expectedIPs] : [],
    skipFallback: entry.skipFallback === true,
    queryStrategy: (entry.queryStrategy as QueryStrategy | undefined) ?? QUERY_STRATEGY_INHERIT,
  }
}

function optionalPort(input: string): number | undefined {
  const raw = input.trim()
  if (!raw) return undefined
  const port = Number(raw)
  if (Number.isFinite(port) && Number.isInteger(port) && port >= 0 && port <= 65535) return port
}

function cleanEntries(entries: string[]) {
  return entries.map(item => item.trim()).filter(item => item.length > 0)
}

/** A DNS entry containing only an address retains its original string representation. */
function formToEntry(form: ServerFormValues): DnsServerEntry | null {
  const address = form.address.trim()
  if (!address) return null
  const domains = cleanEntries(form.domains)
  const expectedIPs = cleanEntries(form.expectedIPs)
  const tag = form.tag.trim()
  const port = optionalPort(form.port)
  const queryStrategy = form.queryStrategy === QUERY_STRATEGY_INHERIT ? undefined : form.queryStrategy
  const ns: NameServer = {
    address,
    ...(port !== undefined ? { port } : {}),
    ...(domains.length > 0 ? { domains } : {}),
    ...(expectedIPs.length > 0 ? { expectedIPs } : {}),
    ...(form.skipFallback ? { skipFallback: true } : {}),
    ...(queryStrategy ? { queryStrategy } : {}),
    ...(tag ? { tag } : {}),
  }
  return Object.keys(ns).length === 1 ? address : ns
}

function updateDns(profile: Profile, updater: (dns: Dns) => Dns): Profile {
  const next = updater(profile.dns ?? defaultDns())
  return { ...profile, dns: next }
}

function replaceServer(profile: Profile, index: number, entry: DnsServerEntry): Profile {
  return updateDns(profile, dns => {
    const servers = [...dns.servers]
    servers[index] = entry
    return { ...dns, servers }
  })
}

function withMappings(dns: Dns, hosts: Record<string, string | string[]>): Dns {
  const next = { ...dns }
  if (Object.keys(hosts).length === 0) delete next.hosts
  else next.hosts = hosts
  return next
}

function setHostMapping(profile: Profile, domain: string, addresses: string[], previousDomain?: string): Profile {
  return updateDns(profile, dns => {
    const hosts: Record<string, string | string[]> = { ...(dns.hosts ?? {}) }
    if (previousDomain && previousDomain !== domain) delete hosts[previousDomain]
    const cleaned = cleanEntries(addresses)
    if (cleaned.length === 0) delete hosts[domain]
    else hosts[domain] = cleaned.length === 1 ? cleaned[0] : cleaned
    return withMappings(dns, hosts)
  })
}

function removeHostMapping(profile: Profile, domain: string): Profile {
  return updateDns(profile, dns => {
    const hosts = { ...(dns.hosts ?? {}) }
    delete hosts[domain]
    return withMappings(dns, hosts)
  })
}

function hostsToList(hosts: Record<string, string | string[]> | undefined): Array<{ domain: string; addresses: string[] }> {
  if (!hosts) return []
  return Object.entries(hosts).map(([domain, value]) => ({
    domain,
    addresses: Array.isArray(value) ? [...value] : [value],
  }))
}

type Translate = ReturnType<typeof useTranslation>['t']
type Guard = () => boolean
type DomainList = ReturnType<typeof hostsToList>
type DnsContext = ReturnType<typeof useDnsProfile>

function useDnsProfile() {
  const profile = useCoreEditorStore(store => store.xrayProfile)
  const updateXrayProfile = useCoreEditorStore(store => store.updateXrayProfile)
  const dns = profile?.dns
  const enabled = dns != null
  const servers = useMemo<DnsServerEntry[]>(() => dns?.servers ?? [], [dns])
  const hostsList = useMemo(() => hostsToList(dns?.hosts), [dns])
  return {
    profile, dns, enabled, servers, hostsList, updateXrayProfile,
    setEnabled: (next: boolean) => updateXrayProfile(current => toggleDns(current, next)),
    patchDns: (patch: Partial<Dns>) => updateXrayProfile(current => updateDns(current, currentDns => mergeDnsPatch(currentDns, patch))),
    ensureEnabled: () => { if (!enabled) updateXrayProfile(current => toggleDns(current, true)) },
  }
}

function toggleDns(profile: Profile, next: boolean) {
  if (next) return { ...profile, dns: profile.dns ?? defaultDns() }
  const { dns: _omitted, ...rest } = profile
  return rest as Profile
}

function useFresh<T>(current: T) {
  const ref = useRef(current)
  ref.current = current
  return ref
}

function useServerState() {
  const [serverDialogOpen, setServerDialogOpen] = useState(false)
  const [dialogMode, setDialogMode] = useState<DialogMode>('edit')
  const [selectedServerIdx, setSelectedServerIdx] = useState(0)
  const [draftServer, setDraftServer] = useState<DnsServerEntry | null>(null)
  const [blockAddWhileDraftOpen, setBlockAddWhileDraftOpen] = useState(false)

  const serverForm = useForm<ServerFormValues>({ defaultValues: entryToForm(null) })
  const initialDraftRef = useRef<DnsServerEntry | null>(null)
  return {
    serverDialogOpen, setServerDialogOpen, dialogMode, setDialogMode, selectedServerIdx, setSelectedServerIdx,
    draftServer, setDraftServer, blockAddWhileDraftOpen, setBlockAddWhileDraftOpen, serverForm, initialDraftRef,
  }
}

type ServerState = ReturnType<typeof useServerState>

function useServerFormReset(state: ServerState, context: DnsContext) {
  const { serverDialogOpen, dialogMode, selectedServerIdx, serverForm } = state
  const latest = useFresh({ profile: context.profile, draftServer: state.draftServer })
  useEffect(() => {
    if (!serverDialogOpen) return
    const { profile, draftServer } = latest.current
    const current = dialogMode === 'add' ? draftServer : profile?.dns?.servers?.[selectedServerIdx] ?? null
    serverForm.reset(entryToForm(current))
  }, [serverDialogOpen, dialogMode, selectedServerIdx, latest, serverForm])
}

function beginAddServer(state: ServerState, context: DnsContext) {
  if (!context.profile) return
  if (state.serverDialogOpen && state.dialogMode === 'add') return state.setBlockAddWhileDraftOpen(true)
  context.ensureEnabled()
  state.initialDraftRef.current = ''
  state.setDraftServer('')
  state.setDialogMode('add')
  state.setServerDialogOpen(true)
}

function beginEditServer(state: ServerState, index: number) {
  if (state.serverDialogOpen && state.dialogMode === 'add') return state.setBlockAddWhileDraftOpen(true)
  state.setDraftServer(null)
  state.setDialogMode('edit')
  state.setSelectedServerIdx(index)
  state.setServerDialogOpen(true)
}

function changeServerDialog(state: ServerState, open: boolean) {
  state.setServerDialogOpen(open)
  if (open) return
  state.setDialogMode('edit')
  state.setDraftServer(null)
}

function commitServer(state: ServerState, context: DnsContext, assertAllowed: Guard, t: Translate) {
  const entry = formToEntry(state.serverForm.getValues())
  if (!entry) {
    state.serverForm.setError('address', {
      type: 'validate',
      message: t('coreEditor.dns.server.addressRequired', { defaultValue: 'Address is required.' }),
    })
    return
  }
  if (!assertAllowed()) return
  if (state.dialogMode === 'add') {
    context.updateXrayProfile(profile => updateDns(profile, dns => ({ ...dns, servers: [...dns.servers, entry] })))
    state.setSelectedServerIdx(context.servers.length)
  } else {
    context.updateXrayProfile(profile => replaceServer(profile, state.selectedServerIdx, entry))
  }
  changeServerDialog(state, false)
}

function serverCatalog(state: ServerState, context: DnsContext) {
  const { updateXrayProfile } = context
  function bulkRemoveServers(indices: number[]) {
    const remove = new Set(indices)
    updateXrayProfile(profile => updateDns(profile, dns => ({ ...dns, servers: dns.servers.filter((_, idx) => !remove.has(idx)) })))
    state.setSelectedServerIdx(0)
  }
  return {
    editServer: (index: number) => beginEditServer(state, index),
    removeServer: (index: number) => bulkRemoveServers([index]),
    bulkRemoveServers,
    reorderServers: (from: number, to: number) => {
      updateXrayProfile(profile => updateDns(profile, dns => ({ ...dns, servers: arrayMove([...dns.servers], from, to) })))
      state.setSelectedServerIdx(selected => remapIndexAfterArrayMove(selected, from, to))
    },
  }
}

function useServerEditor(context: DnsContext, { headerAddPulse, headerAddEpoch }: XrayDnsSectionProps, assertAllowed: Guard, t: Translate) {
  const state = useServerState()
  useServerFormReset(state, context)
  const addServer = () => beginAddServer(state, context)
  useSectionHeaderAddPulseEffect(headerAddPulse, headerAddEpoch, 'dns', addServer)
  const catalog = serverCatalog(state, context)
  return {
    ...state, ...catalog, addServer,
    commitServer: () => commitServer(state, context, assertAllowed, t),
    onServerDialogChange: (open: boolean) => changeServerDialog(state, open),
  }
}

function useHostState() {
  const [hostDialogOpen, setHostDialogOpen] = useState(false)
  const [hostDialogMode, setHostDialogMode] = useState<DialogMode>('edit')
  const [selectedHostDomain, setSelectedHostDomain] = useState<string | null>(null)
  const hostForm = useForm<HostFormValues>({ defaultValues: { domain: '', addresses: [] } })
  const hostInitialDraftRef = useRef<HostFormValues | null>(null)
  return { hostDialogOpen, setHostDialogOpen, hostDialogMode, setHostDialogMode, selectedHostDomain, setSelectedHostDomain, hostForm, hostInitialDraftRef }
}

type HostState = ReturnType<typeof useHostState>

function hostEntry(hostsList: DomainList, domain: string | null): HostFormValues {
  const entry = hostsList.find(item => item.domain === domain)
  return { domain: entry?.domain ?? '', addresses: entry?.addresses ?? [] }
}

function useHostFormReset(state: HostState, context: DnsContext) {
  const latestHosts = useFresh(context.hostsList)
  const { hostDialogOpen, hostDialogMode, selectedHostDomain, hostForm, hostInitialDraftRef } = state
  useEffect(() => {
    if (!hostDialogOpen) return
    hostForm.reset(hostDialogMode === 'add' ? { domain: '', addresses: [] } : hostEntry(latestHosts.current, selectedHostDomain))
    hostInitialDraftRef.current = hostForm.getValues()
  }, [hostDialogOpen, hostDialogMode, selectedHostDomain, latestHosts, hostForm, hostInitialDraftRef])
}

function beginAddHost(state: HostState, context: DnsContext) {
  context.ensureEnabled()
  state.setHostDialogMode('add')
  state.setSelectedHostDomain(null)
  state.hostInitialDraftRef.current = { domain: '', addresses: [] }
  state.setHostDialogOpen(true)
}

function beginEditHost(state: HostState, context: DnsContext, domain: string) {
  state.setHostDialogMode('edit')
  state.setSelectedHostDomain(domain)
  state.hostInitialDraftRef.current = hostEntry(context.hostsList, domain)
  state.setHostDialogOpen(true)
}

function invalidHostField(form: UseFormReturn<HostFormValues>, field: keyof HostFormValues, message: string) {
  form.setError(field, { type: 'validate', message })
  return false
}

function validateHost(form: UseFormReturn<HostFormValues>, values: HostFormValues, t: Translate) {
  if (!values.domain) return invalidHostField(form, 'domain', t('coreEditor.dns.host.domainRequired', { defaultValue: 'Domain is required.' }))
  if (!values.addresses.length) return invalidHostField(form, 'addresses', t('coreEditor.dns.host.addressesRequired', { defaultValue: 'At least one address is required.' }))
  return true
}

function commitHost(state: HostState, context: DnsContext, assertAllowed: Guard, t: Translate) {
  const values = state.hostForm.getValues()
  const domain = values.domain.trim()
  if (!validateHost(state.hostForm, { ...values, domain }, t) || !assertAllowed()) return
  const previous = state.hostDialogMode === 'edit' ? state.selectedHostDomain ?? undefined : undefined
  if (state.hostDialogMode === 'add' && Object.prototype.hasOwnProperty.call(context.profile?.dns?.hosts ?? {}, domain)) {
    invalidHostField(state.hostForm, 'domain', t('coreEditor.dns.host.duplicateDomain', { defaultValue: 'A mapping for that domain already exists.' }))
    return
  }
  context.updateXrayProfile(profile => setHostMapping(profile, domain, values.addresses, previous))
  state.setHostDialogOpen(false)
  state.setSelectedHostDomain(null)
}

function useHostEditor(context: DnsContext, assertAllowed: Guard, t: Translate) {
  const state = useHostState()
  useHostFormReset(state, context)
  return {
    ...state,
    addHost: () => beginAddHost(state, context),
    editHost: (domain: string) => beginEditHost(state, context, domain),
    commitHost: () => commitHost(state, context, assertAllowed, t),
    removeHost: (domain: string) => context.updateXrayProfile(profile => removeHostMapping(profile, domain)),
  }
}

export function useXrayDnsEditor(props: XrayDnsSectionProps) {
  const { t } = useTranslation()
  const context = useDnsProfile()
  const { assertNoPersistBlockingErrors } = useXrayPersistModifyGuard()
  const server = useServerEditor(context, props, assertNoPersistBlockingErrors, t)
  const host = useHostEditor(context, assertNoPersistBlockingErrors, t)
  return { ...context, server, host }
}

export type XrayDnsEditor = ReturnType<typeof useXrayDnsEditor>
