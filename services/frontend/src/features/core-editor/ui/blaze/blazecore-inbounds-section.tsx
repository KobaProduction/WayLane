import { RenameObjectDialog } from './rename-object-dialog'
import { EndpointDialog } from './endpoint-dialog'
import { endpointLabels, type EndpointSelection } from '../../model/blaze/endpoint-selection'
import type { BlazeEntryChange } from '../../lib/blaze-document-draft'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { CoreEditorDataTable } from '../shared/core-editor-data-table'
import { $fetch } from '@/shared/api/http'
import {
  nativeInboundRows, nativeInboundSnapshotFromProtectedDocument,
  type NativeInboundRow,
} from '../../lib/blaze-inbound-projection'
import { BlazeCoreLocalProxyDialog } from './local-proxy-editor'
import type { HysteriaListener, NativeInboundSnapshot, ProxyEntry, RealityListener, WireGuardListener, XhttpListener } from '../../model/blaze/runtime-snapshots'
import { HysteriaDialog } from './hysteria-dialog'
import { BlazeCoreRealityDialog } from './reality-editor'
import { BlazeCoreRealityTargetsDialog } from './reality-target-editor'
import { BlazeCoreWireGuardDialog } from './wireguard-editor'
import type { NativeWireGuardPeerPresetField } from '../../lib/native-preset-slots'
import type { BlazeInboundChange, BlazeNativeEntryChange } from '../../lib/blaze-document-draft'
import { BlazeCoreXhttpDialog } from './xhttp-editor'
import { dependenciesFor, NativeEntryRemoveDialog, type NativeEntryToRemove } from './native-entry-remove-dialog'


type ActiveDialog =
  | { kind: 'hysteria'; item: HysteriaListener | 'new' }
  | { kind: 'local'; item: ProxyEntry | 'new'; newKind?: ProxyEntry['kind'] }
  | { kind: 'xhttp'; item: XhttpListener | 'new' }
  | { kind: 'wg'; item: WireGuardListener | 'new'; newAmnezia?: boolean }
  | { kind: 'reality'; item: RealityListener | 'new' }
  | { kind: 'reality-targets'; item: RealityListener }



type InboundProps = {
  configId: string
  sourceRevision: number
  nativeSummary: { listener_count?: number; names?: string[] } | null
  canEdit: boolean
  disableImmediateWrites: boolean
  disableStaging: boolean
  draftSnapshot: NativeInboundSnapshot | null
  protectedDocument: unknown
  onStageInbound: (change: BlazeInboundChange) => Promise<boolean>
  onBulkRemove: (kind: 'listener' | 'group', names: string[]) => void
  onStageEndpoint: (change: BlazeEntryChange) => Promise<boolean>
  onStageEntryRemove: (change: BlazeNativeEntryChange) => Promise<boolean>
  protectedSnapshot: { revision: number; text: string; document: string } | null
  protectedDraft: string
  onProtectedSnapshot: (revision: number, text: string, document: string) => void
  onProtectedDraftChange: (text: string) => void
  onDirtyChange: (dirty: boolean) => void
  onBindPreset: (entryName: string, fieldPath: '/protocol/password' | '/protocol/private_key') => void
  onBindTlsPreset: (entryName: string) => void
  onBindWgPeerPreset: (entryName: string, peerIndex: number, field: NativeWireGuardPeerPresetField) => void
}
type Translate = (key: string, values?: Record<string, number | string>) => string

function emptyInboundSnapshot(revision: number): NativeInboundSnapshot {
  return { revision, proxies: [], xhttp: [], wireguard: [], wireguard_peers: [], reality: [], tls: [] }
}

type InboundRead = {
  url: string; canEdit: boolean; sourceRevision: number; readSequence: RefObject<number>;
  setLoading: (next: boolean) => void; setError: (next: boolean) => void;
  setLoadedSnapshot: (next: NativeInboundSnapshot | null) => void;
}

async function fetchInboundSnapshot({ url, canEdit, sourceRevision, readSequence, setLoading, setError, setLoadedSnapshot }: InboundRead) {
  const request = ++readSequence.current
  setLoading(true)
  setError(false)
  if (!canEdit) {
    // cores.read may see safe summary names, but typed editor projections require
    // cores.update. Never issue privileged private metadata queries for read-only roles.
    setLoadedSnapshot(emptyInboundSnapshot(sourceRevision))
    setLoading(false)
    return
  }
  try {
    const next = await $fetch<NativeInboundSnapshot>(`${url}/inbounds`, { retry: 0 })
    if (request === readSequence.current) setLoadedSnapshot(next)
  } catch {
    if (request === readSequence.current) { setError(true); setLoadedSnapshot(null) }
  } finally { if (request === readSequence.current) setLoading(false) }
}

function useNativeInboundSnapshot(url: string, canEdit: boolean, sourceRevision: number) {
  const [loadedSnapshot, setLoadedSnapshot] = useState<NativeInboundSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const readSequence = useRef(0)
  const load = useCallback(() => fetchInboundSnapshot({ url, canEdit, sourceRevision, readSequence, setLoading, setError, setLoadedSnapshot }), [url, canEdit, sourceRevision])
  useEffect(() => {
    void load()
    return () => { readSequence.current++ }
  }, [load, sourceRevision])

  return { loadedSnapshot, loading, error, load }
}

function projectEndpointRow(row: NativeInboundRow, item: Required<EndpointSelection> | undefined): NativeInboundRow {
  if (!item) return row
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
    return item && { kind: 'reality', item }
  }
  if (row.kind === 'wg') {
    const item = snapshot.wireguard.find(match)
    return item && { kind: 'wg', item }
  }
  const item = snapshot.xhttp.find(match)
  return item && { kind: 'xhttp', item }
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
  if (canStage && row.editable && (row.kind === 'local' || row.kind === 'wg')) {
    return { key: 'bind-preset', label: tr('presetLinkToField'),
      onSelect: () => onBindPreset(row.name, row.kind === 'wg' ? '/protocol/private_key' : '/protocol/password') }
  }
  return !row.editable ? { key: 'info', label: tr('routeWhyDisabled'), onSelect: () => setInspect(row) } : null
}

function inboundRowActions(row: NativeInboundRow, state: RowActions): InboundAction[] {
  const primary = tlsAction(row, state) ?? realityTargetAction(row, state) ?? rowPrimaryAction(row, state)
  return [...primary ? [primary] : [], ...removalActions(row, state)]
}

function InboundCreateMenu({ tr, setEditing, setEndpoint }: {
  tr: Translate; setEditing: (value: ActiveDialog) => void; setEndpoint: (value: EndpointSelection) => void;
}) {
  return <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="sm"><Plus className="me-2 size-4" aria-hidden />{tr('inboundAdd')}</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-[min(70vh,32rem)] overflow-y-auto">
            <DropdownMenuLabel>Xray · BlazeCore</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'xhttp', item: 'new' })}>VLESS / XHTTP (packet-up)</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>BlazeCore</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'local', item: 'new', newKind: 'mixed' })}>Mixed (HTTP + SOCKS5)</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'local', item: 'new', newKind: 'socks' })}>SOCKS5</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'wg', item: 'new', newAmnezia: false })}>WireGuard</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'wg', item: 'new', newAmnezia: true })}>AmneziaWG</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'reality', item: 'new' })}>REALITY / VLESS</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'hysteria', item: 'new' })}>Hysteria2</DropdownMenuItem>
            {(Object.keys(endpointLabels) as EndpointSelection['kind'][]).filter(kind => !['socks', 'hysteria2'].includes(kind) && (!kind.includes('-') || kind.startsWith('tls-'))).map(kind =>
              <DropdownMenuItem key={kind} onSelect={() => setEndpoint({ kind })}>{endpointLabels[kind]}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
}

type TableProps = RowActions & {
  rows: NativeInboundRow[]; sourceRevision: number; nativeSummary: InboundProps['nativeSummary'];
  onBulkRemove: InboundProps['onBulkRemove']; setEndpoint: (value: EndpointSelection) => void;
  openRow: (row: NativeInboundRow) => void;
}

function InboundTable(actions: TableProps) {
  const { tr, rows, canStage, sourceRevision, snapshot, nativeSummary, onBulkRemove, setEditing, setEndpoint, openRow } = actions
  const columns = useMemo((): ColumnDef<NativeInboundRow, unknown>[] => [
  { accessorKey: 'name', header: tr('outboundName'), cell: ({ row }) => <span className="break-all font-medium">{row.original.name}</span> },
  { accessorKey: 'protocol', header: tr('routeProtocol'), cell: ({ row }) => <span className="text-xs">{row.original.protocol}</span> },
  { accessorKey: 'address', header: tr('inboundAddress'), cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.address}</span> },
  { accessorKey: 'detail', header: tr('inboundSettings'), cell: ({ row }) => <span className="break-words text-xs text-muted-foreground">{row.original.detail}</span> },
], [tr])

  return <>
      <CoreEditorDataTable columns={columns} data={rows}
        getRowId={entry => entry.name} getSearchableText={entry => `${entry.name} ${entry.protocol} ${entry.address} ${entry.detail}`}
        onRowClick={openRow} canEditRow={row => canStage && row.editable} enableSelection={canStage && snapshot.revision === sourceRevision}
        removalBlockers={index => dependenciesFor(snapshot.dependencies, rows[index].name)
          .map(ref => rows[index].name + ' → ' + tr(`dependency_${ref.kind}`) + ' · ' + ref.name)}
        onBulkRemove={indices => onBulkRemove('listener', indices.map(index => rows[index].name))}
        getRowActions={row => inboundRowActions(row, actions)}
        emptyLabel={tr('inboundEmpty')} searchPlaceholder={tr('inboundSearch')}
        toolbarActions={canStage ? <InboundCreateMenu tr={tr} setEditing={setEditing} setEndpoint={setEndpoint} /> : undefined}
      />
      {(nativeSummary?.listener_count ?? rows.length) > rows.length && <p role="status" className="text-xs text-muted-foreground">
        {tr('inboundPartial', { count: nativeSummary?.listener_count ?? 0 })}
      </p>}
      {snapshot.revision !== sourceRevision && <p role="status" className="text-xs text-muted-foreground">
        {tr('inboundStale', { revision: snapshot.revision })}
      </p>}
    </>
}

type NativeDialogsProps = Pick<InboundProps, 'configId' | 'protectedSnapshot' | 'protectedDraft' |
  'onProtectedSnapshot' | 'onProtectedDraftChange' | 'onStageInbound' | 'onDirtyChange' | 'onBindWgPeerPreset'> & {
  editing: ActiveDialog; snapshot: NativeInboundSnapshot | null; close: () => void; canStage: boolean; directEdit: boolean;
}

function NativeInboundDialogs({ configId, protectedSnapshot, protectedDraft, onProtectedSnapshot, onProtectedDraftChange,
  onStageInbound, onDirtyChange, onBindWgPeerPreset, editing, snapshot, close, canStage, directEdit }: NativeDialogsProps) {
  return <>
    {editing.kind === 'hysteria' && <HysteriaDialog item={editing.item}
      onClose={close} onStage={onStageInbound} onDirtyChange={onDirtyChange} />}
    {editing.kind === 'local' && snapshot && <BlazeCoreLocalProxyDialog
      key={`local:${editing.item === 'new' ? editing.newKind : editing.item.name}`}
      item={editing.item} kind={editing.newKind}
      onClose={close} onStage={onStageInbound} onDirtyChange={onDirtyChange} />}
    {editing.kind === 'xhttp' && snapshot && <BlazeCoreXhttpDialog
      key={`xhttp:${editing.item === 'new' ? 'new' : editing.item.name}`}
      item={editing.item}
      onClose={close} onStage={onStageInbound} onDirtyChange={onDirtyChange} />}
    {editing.kind === 'wg' && snapshot && <BlazeCoreWireGuardDialog
      key={`wg:${editing.item === 'new' ? String(editing.newAmnezia) : editing.item.name}`}
      revision={snapshot.revision} item={editing.item} newAmnezia={editing.newAmnezia}
      peerInventory={editing.item === 'new' ? null : snapshot.wireguard_peers.find(value => value.name === (editing.item as WireGuardListener).name) ?? null}
      onClose={close} onStage={onStageInbound}
      allowPeerOperations={canStage} allowPresetBinding={directEdit} onDirtyChange={onDirtyChange}
      onBindPeerPreset={(name, peerIndex, field) => {
        close()
        onBindWgPeerPreset(name, peerIndex, field)
      }} />}
    {editing.kind === 'reality' && snapshot && <BlazeCoreRealityDialog
      key={`reality:${editing.item === 'new' ? 'new' : editing.item.name}`}
      item={editing.item}
      onClose={close} onStage={onStageInbound} onDirtyChange={onDirtyChange} />}
    {editing.kind === 'reality-targets' && snapshot && <BlazeCoreRealityTargetsDialog
      key={`reality-targets:${editing.item.name}`}
      configId={configId} revision={snapshot.revision} item={editing.item}
      protectedSnapshot={protectedSnapshot} protectedDraft={protectedDraft}
      onProtectedSnapshot={onProtectedSnapshot} onProtectedDraftChange={onProtectedDraftChange}
      onClose={close} onDirtyChange={onDirtyChange} />}
  </>
}

/** Single shared inbound list with protected native protocol adapters. */
export function BlazeCoreInboundsSection({
  configId, sourceRevision, nativeSummary, canEdit, disableImmediateWrites, disableStaging,
  draftSnapshot, protectedDocument, protectedSnapshot, protectedDraft,
  onProtectedSnapshot, onProtectedDraftChange, onStageInbound, onStageEndpoint, onStageEntryRemove, onBulkRemove,
  onDirtyChange, onBindPreset, onBindTlsPreset, onBindWgPeerPreset,
}: InboundProps) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
const directEdit = canEdit && !disableImmediateWrites
const canStage = canEdit && !disableStaging
  const url = `/api/core-configurations/blazecore/${configId}`
  const { loadedSnapshot, loading, error, load } = useNativeInboundSnapshot(url, canEdit, sourceRevision)
  const snapshot = useMemo(() => {
    const source = draftSnapshot ?? loadedSnapshot
    return source && protectedDocument
      ? nativeInboundSnapshotFromProtectedDocument(protectedDocument, source)
      : source
  }, [draftSnapshot, loadedSnapshot, protectedDocument])
  const [renaming, setRenaming] = useState<string>()
  const [endpoint, setEndpoint] = useState<EndpointSelection | null>(null)
  const [editing, setEditing] = useState<ActiveDialog | null>(null)
  const [inspect, setInspect] = useState<NativeInboundRow | null>(null)
  const [removeEntry, setRemoveEntry] = useState<NativeEntryToRemove | null>(null)
  const rows = useMemo(() => snapshot ? inboundRows(snapshot, nativeSummary?.names ?? [], tr) : [], [snapshot, nativeSummary, t])
  function openRow(row: NativeInboundRow) {
    if (!snapshot) return
    if (!canStage) { setInspect(row); return }
    const item = snapshot.endpoints?.find(value => value.name === row.name)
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
    {snapshot && !loading && <InboundTable tr={tr} canStage={canStage} editable={directEdit} snapshot={snapshot}
      currentRevision={snapshot.revision === sourceRevision} modalOpen={!!editing} rows={rows}
      sourceRevision={sourceRevision} nativeSummary={nativeSummary} onBulkRemove={onBulkRemove} openRow={openRow}
      setEditing={setEditing} setEndpoint={setEndpoint} setInspect={setInspect} setRemoveEntry={setRemoveEntry} setRenaming={setRenaming}
      onBindPreset={onBindPreset} onBindTlsPreset={onBindTlsPreset} />}
    {canEdit && editing && <NativeInboundDialogs configId={configId} editing={editing} snapshot={snapshot}
      canStage={canStage} directEdit={directEdit} close={() => setEditing(null)}
      protectedSnapshot={protectedSnapshot} protectedDraft={protectedDraft}
      onProtectedSnapshot={onProtectedSnapshot} onProtectedDraftChange={onProtectedDraftChange}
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
