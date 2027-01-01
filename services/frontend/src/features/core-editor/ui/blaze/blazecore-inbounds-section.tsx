import type { ProxyPresetPath, RealityPresetSlot } from '../../model/blaze/blaze-route-query'
import { RenameObjectDialog } from './rename-object-dialog'
import { EndpointDialog } from './endpoint-dialog'
import { endpointLabels, streamProtocols, type EndpointSelection } from '../../model/blaze/endpoint-selection'
import type { BlazeEntryChange, EntryRemoval } from '../../lib/blaze-document-draft'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { RefreshCw, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { EndpointTable } from '../shared/endpoint-table'
import { streamOptions, type ProtocolAction } from '../../model/endpoint-catalog'
import { fetchInboundSnapshot } from '../../model/blaze/inbound-snapshot'
import { $fetch } from '@/shared/api/http'
import {
  nativeInboundRows,
  type NativeInboundRow,
} from '../../lib/blaze-inbound-projection'
import { BlazeCoreLocalProxyDialog } from './local-proxy-editor'
import type { HysteriaListener, NativeInboundSnapshot, ProxyEntry, RealityListener, WireGuardListener } from '../../model/blaze/runtime-snapshots'
import { HysteriaDialog } from './hysteria-dialog'
import { StreamInboundDialog } from './stream-inbound-dialog'
import { streamProtocol, isStreamEndpoint, streamSecurity, type StreamSelection } from '../../model/blaze/inbound-protocol'
import { BlazeCoreRealityTargetsDialog } from './reality-target-editor'
import { BlazeCoreWireGuardDialog } from './wireguard-editor'
import type { NativeWireGuardPeerPresetField } from '../../lib/native-preset-slots'
import type { BlazeInboundChange, BlazeNativeEntryChange } from '../../lib/blaze-document-draft'
import { dependenciesFor, NativeEntryRemoveDialog, type NativeEntryToRemove } from './native-entry-remove-dialog'


type ActiveDialog =
  | { kind: 'hysteria'; item: HysteriaListener | 'new' }
  | { kind: 'local'; item: ProxyEntry | 'new' }
  | { kind: 'stream'; selection: StreamSelection }
  | { kind: 'wg'; item: WireGuardListener | 'new' }
  | { kind: 'reality-targets'; item: RealityListener }



type InboundProps = {
  configId: string
  sourceRevision: number
  nativeSummary: { listener_count?: number; names?: string[] } | null
  canEdit: boolean
  disableImmediateWrites: boolean
  disableStaging: boolean
  draftSnapshot: NativeInboundSnapshot | null
  targetDocument?: unknown
  onBindRealityPreset: (name: string, index: number, slot: RealityPresetSlot) => void
  onStageInbound: (change: BlazeInboundChange) => Promise<boolean>
  onBulkRemove: (removals: EntryRemoval[]) => void
  onStageEndpoint: (change: BlazeEntryChange) => Promise<boolean>
  onStageEntryRemove: (change: BlazeNativeEntryChange) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
  onBindPreset: (entryName: string, fieldPath: ProxyPresetPath | '/protocol/private_key') => void
  onBindTlsPreset: (entryName: string) => void
  onBindWgPeerPreset: (entryName: string, peerIndex: number, field: NativeWireGuardPeerPresetField) => void
}
type Translate = (key: string, values?: Record<string, number | string>) => string

function useNativeInboundSnapshot(url: string, canEdit: boolean, sourceRevision: number) {
  const [loadedSnapshot, setLoadedSnapshot] = useState<NativeInboundSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const readSequence = useRef(0)
  const load = useCallback(() => fetchInboundSnapshot({
    read: () => $fetch<NativeInboundSnapshot>(`${url}/inbounds`, { retry: 0 }),
    canEdit, sourceRevision, readSequence, setLoading, setError, setLoadedSnapshot,
  }), [url, canEdit, sourceRevision])
  useEffect(() => {
    void load()
    return () => { readSequence.current++ }
  }, [load, sourceRevision])

  return { loadedSnapshot, loading, error, load }
}

function projectEndpointRow(row: NativeInboundRow, item: Required<EndpointSelection> | undefined): NativeInboundRow {
  if (!item) return row
  if (isStreamEndpoint(item.kind)) {
    const protocol = streamProtocols[streamProtocol(item.kind)]
    return { ...row, protocol, address: item.address, detail: streamSecurity(item.kind) === 'tls' ? 'TCP · TLS' : 'TCP', editable: true }
  }
  const detail = item.kind.startsWith('tls-') ? 'TLS' : item.kind === 'tuic' ? 'QUIC' : 'TCP'
  return { ...row, protocol: endpointLabels[item.kind], address: item.address, detail, editable: true }
}

function inboundRows(snapshot: NativeInboundSnapshot, knownNames: string[], tr: Translate) {
  const { proxies, xhttp, wireguard, reality, tls, hysteria, endpoints } = snapshot
  const rows = nativeInboundRows(proxies, xhttp, knownNames, wireguard, reality, tr, tls, hysteria)
  return rows.map(row => projectEndpointRow(row, endpoints?.find(item => item.name === row.name)))
}

function tunnelDialog(row: NativeInboundRow, snapshot: NativeInboundSnapshot): ActiveDialog | undefined {
  const match = (entry: { name: string }) => entry.name === row.name
  if (row.kind === 'reality') {
    const item = snapshot.reality.find(match)
    return item && { kind: 'stream', selection: { kind: 'reality', item } }
  }
  if (row.kind === 'wg') {
    const item = snapshot.wireguard.find(match)
    return item && { kind: 'wg', item }
  }
  const item = snapshot.xhttp.find(match)
  return item && { kind: 'stream', selection: { kind: 'xhttp', item } }
}

function protocolDialog(row: NativeInboundRow, snapshot: NativeInboundSnapshot): ActiveDialog | undefined {
  const match = (entry: { name: string }) => entry.name === row.name
  if (row.kind === 'hysteria') {
    const item = snapshot.hysteria?.find(match)
    return item && { kind: 'hysteria', item }
  }
  if (row.kind === 'local') {
    const item = snapshot.proxies.find(match)
    return item && { kind: 'local', item }
  }
  return tunnelDialog(row, snapshot)
}

type InboundAction = { key: string; label: string; onSelect: () => void; icon?: ReactNode }
type RowActions = {
  tr: Translate; canStage: boolean; editable: boolean; currentRevision: boolean; modalOpen: boolean; snapshot: NativeInboundSnapshot;
  setRenaming: (value: string) => void; setRemoveEntry: (value: NativeEntryToRemove) => void;
  setEditing: (value: ActiveDialog) => void; setInspect: (value: NativeInboundRow) => void;
  onBindPreset: InboundProps['onBindPreset']; onBindTlsPreset: InboundProps['onBindTlsPreset'];
}

function removalActions(row: NativeInboundRow, state: RowActions): InboundAction[] {
  const { tr, canStage, editable, currentRevision, modalOpen, setRenaming, setRemoveEntry } = state
  if (!canStage || !currentRevision || modalOpen) return []
  return [
    ...(editable ? [{ key: 'rename', label: tr('renameObject'), onSelect: () => setRenaming(row.name) }] : []),
    { key: 'remove-entry', label: tr('nativeEntryRemove'), icon: <Trash2 className="size-4 shrink-0" aria-hidden />,
      onSelect: () => setRemoveEntry({ kind: 'listener', name: row.name }) },
  ]
}

function tlsAction(row: NativeInboundRow, { canStage, currentRevision, tr, snapshot, onBindTlsPreset }: RowActions): InboundAction | null {
  if (!canStage || !currentRevision || row.kind !== 'tls') return null
  const bindable = snapshot.tls.find(item => item.name === row.name)?.bindable_count ?? 0
  return bindable > 0 ? { key: 'bind-tls', label: tr('inboundTlsBind'), onSelect: () => onBindTlsPreset(row.name) } : null
}

function realityTargetAction(row: NativeInboundRow, state: RowActions): InboundAction | null {
  const { tr, canStage, currentRevision, modalOpen, snapshot, setEditing } = state
  if (!canStage || modalOpen || !currentRevision || row.kind !== 'reality') return null
  const item = snapshot.reality.find(entry => entry.name === row.name)
  return item ? { key: 'reality-targets', label: tr('realityTargetsAction'), onSelect: () => setEditing({ kind: 'reality-targets', item }) } : null
}

function rowPrimaryAction(row: NativeInboundRow, state: RowActions): InboundAction | null {
  const { canStage, tr, onBindPreset, setInspect } = state
  if (canStage && row.editable && row.kind === 'wg') {
    return { key: 'bind-preset', label: tr('presetLinkToField'),
      onSelect: () => onBindPreset(row.name, '/protocol/private_key') }
  }
  return !row.editable ? { key: 'info', label: tr('routeWhyDisabled'), onSelect: () => setInspect(row) } : null
}

function inboundRowActions(row: NativeInboundRow, state: RowActions): InboundAction[] {
  const primary = tlsAction(row, state) ?? realityTargetAction(row, state) ?? rowPrimaryAction(row, state)
  return [...primary ? [primary] : [], ...removalActions(row, state)]
}

const otherInbounds = ['shadowsocks', 'snell', 'tuic', 'tls-anytls', 'tls-naiveproxy'] as const satisfies readonly EndpointSelection['kind'][]

function inboundActions({ setEditing, setEndpoint }: TableProps): ProtocolAction[] {
  return [
    ...streamOptions.map(({ value: kind }) => ({
      value: kind, create: () => setEditing({ kind: 'stream', selection: { kind, item: 'new' } }),
    })),
    { value: 'mixed', label: 'HTTP / SOCKS5 / Mixed', create: () => setEditing({ kind: 'local', item: 'new' }) },
    { value: 'wireguard', label: 'WireGuard / AmneziaWG', create: () => setEditing({ kind: 'wg', item: 'new' }) },
    { value: 'hysteria2', create: () => setEditing({ kind: 'hysteria', item: 'new' }) },
    ...otherInbounds.map(kind => ({ value: kind, create: () => setEndpoint({ kind }) })),
  ]
}

function describeInbound({ name, protocol, address, detail }: NativeInboundRow) {
  return { name, protocols: [protocol], address, detail }
}

type TableProps = RowActions & {
  rows: NativeInboundRow[]; sourceRevision: number; nativeSummary: InboundProps['nativeSummary'];
  onBulkRemove: InboundProps['onBulkRemove']; setEndpoint: (value: EndpointSelection) => void;
  openRow: (row: NativeInboundRow) => void;
}

function InboundTable(actions: TableProps) {
  const { tr, rows, canStage, sourceRevision, snapshot, nativeSummary, onBulkRemove, openRow } = actions
  return <>
      <EndpointTable direction="inbound" data={rows} describe={describeInbound}
        protocols={canStage ? inboundActions(actions) : undefined} getRowId={entry => entry.name}
        onRowClick={openRow} canEditRow={row => canStage && row.editable} enableSelection={canStage && snapshot.revision === sourceRevision}
        removalBlockers={index => dependenciesFor(snapshot.dependencies, rows[index].name)
          .map(ref => rows[index].name + ' → ' + tr(`dependency_${ref.kind}`) + ' · ' + ref.name)}
        onBulkRemove={indices => onBulkRemove(indices.map(index => ({
          operation: 'native_entry_remove', kind: 'listener', name: rows[index].name,
        })))}
        getRowActions={row => inboundRowActions(row, actions)}
      />
      {(nativeSummary?.listener_count ?? rows.length) > rows.length && <p role="status" className="text-xs text-muted-foreground">
        {tr('inboundPartial', { count: nativeSummary?.listener_count ?? 0 })}
      </p>}
      {snapshot.revision !== sourceRevision && <p role="status" className="text-xs text-muted-foreground">
        {tr('inboundStale', { revision: snapshot.revision })}
      </p>}
    </>
}

type NativeDialogsProps = Pick<InboundProps, 'onBindPreset' | 'configId' | 'targetDocument' | 'onBindRealityPreset' | 'onStageEndpoint' | 'onStageInbound' | 'onDirtyChange' | 'onBindWgPeerPreset'> & {
  editing: ActiveDialog; snapshot: NativeInboundSnapshot | null; close: () => void; canStage: boolean; directEdit: boolean;
}

function NativeInboundDialogs({ onBindPreset, configId, targetDocument, onBindRealityPreset, onStageEndpoint,
  onStageInbound, onDirtyChange, onBindWgPeerPreset, editing, snapshot, close, canStage, directEdit }: NativeDialogsProps) {
  return <>
    {editing.kind === 'hysteria' && <HysteriaDialog item={editing.item}
      onClose={close} onStage={onStageInbound} onDirtyChange={onDirtyChange} />}
    {editing.kind === 'local' && snapshot && <BlazeCoreLocalProxyDialog onBindPreset={onBindPreset}
      key={`local:${editing.item === 'new' ? 'new' : editing.item.name}`}
      item={editing.item}
      onClose={close} onStage={onStageInbound} onDirtyChange={onDirtyChange} />}
    {editing.kind === 'stream' && <StreamInboundDialog selection={editing.selection}
      onClose={close} onStage={onStageInbound} onDirtyChange={onDirtyChange} />}
    {editing.kind === 'wg' && snapshot && <BlazeCoreWireGuardDialog
      key={`wg:${editing.item === 'new' ? 'new' : editing.item.name}`}
      revision={snapshot.revision} item={editing.item} listeners={snapshot.wireguard} udpListeners={snapshot.udp_listeners}
      peerInventory={editing.item === 'new' ? null : snapshot.wireguard_peers.find(value => value.name === (editing.item as WireGuardListener).name) ?? null}
      onClose={close} onStage={onStageInbound}
      allowPeerOperations={canStage} allowPresetBinding={directEdit} onDirtyChange={onDirtyChange}
      onBindPeerPreset={(name, peerIndex, field) => {
        close()
        onBindWgPeerPreset(name, peerIndex, field)
      }} />}
    {editing.kind === 'reality-targets' && snapshot && <BlazeCoreRealityTargetsDialog
      key={`reality-targets:${editing.item.name}`}
      configId={configId} revision={snapshot.revision} item={editing.item}
      targetDocument={targetDocument} onStage={onStageEndpoint}
      onBindPreset={(index, slot) => {
        close()
        onBindRealityPreset(editing.item.name, index, slot)
      }}
      onClose={close} onDirtyChange={onDirtyChange} />}
  </>
}

/** Single shared inbound list with protected native protocol adapters. */
export function BlazeCoreInboundsSection({
  configId, sourceRevision, nativeSummary, canEdit, disableImmediateWrites, disableStaging,
  draftSnapshot, targetDocument, onBindRealityPreset, onStageInbound, onStageEndpoint, onStageEntryRemove, onBulkRemove,
  onDirtyChange, onBindPreset, onBindTlsPreset, onBindWgPeerPreset,
}: InboundProps) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
  const directEdit = canEdit && !disableImmediateWrites
  const canStage = canEdit && !disableStaging
  const url = `/api/core-configurations/blazecore/${configId}`
  const { loadedSnapshot, loading, error, load } = useNativeInboundSnapshot(url, canEdit, sourceRevision)
  const snapshot = draftSnapshot ?? loadedSnapshot
  const [renaming, setRenaming] = useState<string>()
  const [endpoint, setEndpoint] = useState<EndpointSelection | null>(null)
  const [editing, setEditing] = useState<ActiveDialog | null>(null)
  const [inspect, setInspect] = useState<NativeInboundRow | null>(null)
  const [removeEntry, setRemoveEntry] = useState<NativeEntryToRemove | null>(null)
  const rows = useMemo(() => snapshot ? inboundRows(snapshot, nativeSummary?.names ?? [], tr) : [], [snapshot, nativeSummary, t])
  function openRow(row: NativeInboundRow) {
    if (!snapshot) return
    if (!canStage || snapshot.revision !== sourceRevision) { setInspect(row); return }
    const item = snapshot.endpoints?.find(value => value.name === row.name)
    if (item && isStreamEndpoint(item.kind)) {
      setEditing({ kind: 'stream', selection: { kind: item.kind, item } })
      return
    }
    if (item) { setEndpoint(item); return }
    if (row.kind === 'other' || row.kind === 'tls') { setInspect(row); return }
    const editor = protocolDialog(row, snapshot)
    if (editor) setEditing(editor)
  }
  return <section className="min-w-0 space-y-3" aria-label={tr('inboundAria')}>
    {renaming && <RenameObjectDialog name={renaming} kind="listener" onStage={onStageEndpoint}
      onClose={() => setRenaming(undefined)} />}
    {endpoint && <EndpointDialog direction="inbound" item={endpoint} onStage={onStageEndpoint}
      onClose={() => setEndpoint(null)} onDirtyChange={onDirtyChange} />}
    {error && <div role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">
      {tr('inboundLoadError')} <Button type="button" variant="outline" size="sm" onClick={() => void load()}><RefreshCw className="size-4" />{tr('inboundReload')}</Button>
    </div>}
    {loading && <p role="status" className="text-sm text-muted-foreground">{tr('inboundLoading')}</p>}
    {snapshot && !loading && <InboundTable tr={tr} canStage={canStage && snapshot.revision === sourceRevision} editable={directEdit} snapshot={snapshot}
      currentRevision={snapshot.revision === sourceRevision} modalOpen={!!editing} rows={rows}
      sourceRevision={sourceRevision} nativeSummary={nativeSummary} onBulkRemove={onBulkRemove} openRow={openRow}
      setEditing={setEditing} setEndpoint={setEndpoint} setInspect={setInspect} setRemoveEntry={setRemoveEntry} setRenaming={setRenaming}
      onBindPreset={onBindPreset} onBindTlsPreset={onBindTlsPreset} />}
    {canEdit && editing && <NativeInboundDialogs onBindPreset={onBindPreset} configId={configId} editing={editing} snapshot={snapshot}
      canStage={canStage} directEdit={directEdit} close={() => setEditing(null)}
      targetDocument={targetDocument} onStageEndpoint={onStageEndpoint} onBindRealityPreset={onBindRealityPreset}
      onStageInbound={onStageInbound} onDirtyChange={onDirtyChange} onBindWgPeerPreset={onBindWgPeerPreset} />}
    <NativeEntryRemoveDialog dependencies={snapshot?.dependencies} target={removeEntry}
      onClose={() => setRemoveEntry(null)}
      onStage={target => onStageEntryRemove({ operation: 'native_entry_remove', ...target })} />
    <Dialog open={inspect !== null} onOpenChange={open => { if (!open) setInspect(null) }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{tr('inboundInspectTitle', { name: inspect?.name ?? '' })}</DialogTitle>
          <DialogDescription>{canEdit ? tr('inboundInspectDescription') : tr('nativeNoAccess')}</DialogDescription>
        </DialogHeader>
        <DialogFooter><Button type="button" variant="outline" onClick={() => setInspect(null)}>{tr('routeClose')}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
}
