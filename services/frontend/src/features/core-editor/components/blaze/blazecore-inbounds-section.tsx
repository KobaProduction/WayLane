import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CoreEditorDataTable } from '@/features/core-editor/components/shared/core-editor-data-table'
import { $fetch } from '@/service/http'
import { nativeInboundRows, type NativeInboundRow, type NativeTlsListener } from './inbound-list'
import { BlazeCoreLocalProxyDialog, type ProxyEntry } from './local-proxy-editor'
import type { NativeTemplateType } from '@/features/nodes/components/native-editor-templates'
import { BlazeCoreRealityDialog, type RealityListener } from './reality-editor'
import { BlazeCoreRealityTargetsDialog } from './reality-target-editor'
import { BlazeCoreWireGuardDialog, type WireGuardListener } from './wireguard-editor'
import type { NativeWireGuardPeerPresetField } from '@/features/core-editor/kit/native-preset-slots'
import { BlazeCoreXhttpDialog, type XhttpListener } from './xhttp-editor'
import { NativeEntryRemoveDialog, type NativeEntryToRemove } from './native-entry-remove-dialog'

type Snapshot = { revision: number; proxies: ProxyEntry[]; xhttp: XhttpListener[]; wireguard: WireGuardListener[];
  reality: RealityListener[]; tls: NativeTlsListener[] }
type ActiveDialog =
  | { kind: 'local'; item: ProxyEntry | 'new'; newKind?: ProxyEntry['kind'] }
  | { kind: 'xhttp'; item: XhttpListener | 'new' }
  | { kind: 'wg'; item: WireGuardListener | 'new'; newAmnezia?: boolean }
  | { kind: 'reality'; item: RealityListener | 'new' }
  | { kind: 'reality-targets'; item: RealityListener }


/** Single PasarGuard inbound list with protected native protocol adapters. */
export function BlazeCoreInboundsSection({
  configId, sourceRevision, nativeSummary, canEdit, disableImmediateWrites,
  protectedSnapshot, protectedDraft, onProtectedSnapshot, onProtectedDraftChange,
  onSaved, onDirtyChange, onCreateTemplate, onBindPreset, onBindTlsPreset, onBindWgPeerPreset,
}: {
  configId: string
  sourceRevision: number
  nativeSummary: { listener_count?: number; names?: string[] } | null
  canEdit: boolean
  disableImmediateWrites: boolean
  protectedSnapshot: { revision: number; text: string } | null
  protectedDraft: string
  onProtectedSnapshot: (revision: number, text: string) => void
  onProtectedDraftChange: (text: string) => void
  onSaved: () => void
  onDirtyChange: (dirty: boolean) => void
  onCreateTemplate: (template: NativeTemplateType) => void
  onBindPreset: (entryName: string, fieldPath: '/protocol/password' | '/protocol/private_key') => void
  onBindTlsPreset: (entryName: string) => void
  onBindWgPeerPreset: (entryName: string, peerIndex: number, field: NativeWireGuardPeerPresetField) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
const directEdit = canEdit && !disableImmediateWrites
const columns = useMemo((): ColumnDef<NativeInboundRow, unknown>[] => [
  { accessorKey: 'name', header: tr('outboundName'), cell: ({ row }) => <span className="break-all font-medium">{row.original.name}</span> },
  { accessorKey: 'protocol', header: tr('routeProtocol'), cell: ({ row }) => <span className="text-xs">{row.original.protocol}</span> },
  { accessorKey: 'address', header: tr('inboundAddress'), cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.address}</span> },
  { accessorKey: 'detail', header: tr('inboundSettings'), cell: ({ row }) => <span className="break-words text-xs text-muted-foreground">{row.original.detail}</span> },
], [t])

  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [editing, setEditing] = useState<ActiveDialog | null>(null)
  const [inspect, setInspect] = useState<NativeInboundRow | null>(null)
  const [removeEntry, setRemoveEntry] = useState<NativeEntryToRemove | null>(null)
  const readSequence = useRef(0)
  const url = `/api/core-configurations/blazecore/${configId}`

  const load = useCallback(async () => {
    const request = ++readSequence.current
    setLoading(true)
    setError(false)
    if (!canEdit) {
      // cores.read may see safe summary names, but typed editor projections require
      // cores.update. Never issue privileged private metadata queries for read-only roles.
      setSnapshot({ revision: sourceRevision, proxies: [], xhttp: [], wireguard: [], reality: [], tls: [] })
      setLoading(false)
      return
    }
    try {
      const next = await $fetch<Snapshot>(`${url}/inbounds`, { retry: 0 })
      if (request === readSequence.current) setSnapshot(next)
    } catch {
      if (request === readSequence.current) { setError(true); setSnapshot(null) }
    } finally { if (request === readSequence.current) setLoading(false) }
  }, [url, canEdit, sourceRevision])
  useEffect(() => {
    void load()
    return () => { readSequence.current++ }
  }, [load, sourceRevision])

  const rows = useMemo(() => snapshot
    ? nativeInboundRows(snapshot.proxies, snapshot.xhttp, nativeSummary?.names ?? [], snapshot.wireguard, snapshot.reality, tr, snapshot.tls) : [],
    [snapshot, nativeSummary, t])

  function openRow(row: NativeInboundRow) {
    if (!snapshot) return
    if (!directEdit) { setInspect(row); return }
    if (row.kind === 'other' || row.kind === 'tls') { setInspect(row); return }
    if (row.kind === 'local') {
      const item = snapshot.proxies.find(entry => entry.name === row.name)
      if (item) setEditing({ kind: 'local', item })
    } else if (row.kind === 'reality') {
      const item = snapshot.reality.find(entry => entry.name === row.name)
      if (item) setEditing({ kind: 'reality', item })
    } else if (row.kind === 'wg') {
      const item = snapshot.wireguard.find(entry => entry.name === row.name)
      if (item) setEditing({ kind: 'wg', item })
    } else {
      const item = snapshot.xhttp.find(entry => entry.name === row.name)
      if (item) setEditing({ kind: 'xhttp', item })
    }
  }
  function saved() {
    setEditing(null)
    void load()
    onSaved()
  }

  return <section className="min-w-0 space-y-3" aria-label={tr('inboundAria')}>
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-base font-semibold">{tr('inboundTitle')}</h2>
        <p className="text-xs text-muted-foreground">{tr('inboundDescription')}</p>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={loading || !!editing} onClick={() => void load()}>
        <RefreshCw className="me-2 size-4" aria-hidden />{tr('inboundReload')}
      </Button>
    </div>
    {error && <div role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">
      {tr('inboundLoadError')}
    </div>}
    {loading && <p role="status" className="text-sm text-muted-foreground">{tr('inboundLoading')}</p>}
    {snapshot && !loading && <>
      <CoreEditorDataTable columns={columns} data={rows}
        getRowId={entry => entry.name} getSearchableText={entry => `${entry.name} ${entry.protocol} ${entry.address} ${entry.detail}`}
        onRowClick={openRow} canEditRow={row => directEdit && row.editable} enableSelection={false}
        getRowActions={row => {
          const remove = directEdit && snapshot.revision === sourceRevision && !editing
            ? [{ key: 'remove-entry', label: tr('nativeEntryRemove'),
                icon: <Trash2 className="size-4 shrink-0" aria-hidden />,
                onSelect: () => setRemoveEntry({ kind: 'listener' as const, name: row.name }) }]
            : []
          if (directEdit && row.kind === 'tls' && snapshot.revision === sourceRevision &&
              (snapshot.tls.find(item => item.name === row.name)?.bindable_count ?? 0) > 0) {
            return [{ key: 'bind-tls', label: tr('inboundTlsBind'),
              onSelect: () => onBindTlsPreset(row.name) }, ...remove]
          }
          if (canEdit && !editing && row.kind === 'reality' && snapshot.revision === sourceRevision) {
            const item = snapshot.reality.find(entry => entry.name === row.name)
            if (item) return [{ key: 'reality-targets', label: tr('realityTargetsAction'),
              onSelect: () => setEditing({ kind: 'reality-targets', item }) }, ...remove]
          }
          if (directEdit && row.editable && (row.kind === 'local' || row.kind === 'wg')) {
            return [{ key: 'bind-preset', label: tr('presetLinkToField'),
              onSelect: () => onBindPreset(row.name, row.kind === 'wg' ? '/protocol/private_key' : '/protocol/password') }, ...remove]
          }
          return [...(!row.editable ? [{ key: 'info', label: tr('routeWhyDisabled'), onSelect: () => setInspect(row) }] : []), ...remove]
        }}
        emptyLabel={tr('inboundEmpty')} searchPlaceholder={tr('inboundSearch')}
        toolbarActions={directEdit ? <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="sm"><Plus className="me-2 size-4" aria-hidden />{tr('inboundAdd')}</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'local', item: 'new', newKind: 'mixed' })}>Mixed (HTTP + SOCKS5)</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'local', item: 'new', newKind: 'socks' })}>SOCKS5</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'xhttp', item: 'new' })}>VLESS / XHTTP (packet-up)</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'wg', item: 'new', newAmnezia: false })}>WireGuard · inbound</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'wg', item: 'new', newAmnezia: true })}>AmneziaWG · inbound</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'reality', item: 'new' })}>REALITY / VLESS · inbound</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onCreateTemplate('hysteria2-server')}>Hysteria2 · inbound</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu> : undefined}
      />
      {(nativeSummary?.listener_count ?? rows.length) > rows.length && <p role="status" className="text-xs text-muted-foreground">
        {tr('inboundPartial', { count: nativeSummary?.listener_count ?? 0 })}
      </p>}
      {snapshot.revision !== sourceRevision && <p role="status" className="text-xs text-muted-foreground">
        {tr('inboundStale', { revision: snapshot.revision })}
      </p>}
    </>}
    {directEdit && editing?.kind === 'local' && snapshot && <BlazeCoreLocalProxyDialog
      key={`local:${editing.item === 'new' ? editing.newKind : editing.item.name}`}
      configId={configId} revision={snapshot.revision} item={editing.item} kind={editing.newKind}
      onClose={() => setEditing(null)} onSaved={saved} onDirtyChange={onDirtyChange} />}
    {directEdit && editing?.kind === 'xhttp' && snapshot && <BlazeCoreXhttpDialog
      key={`xhttp:${editing.item === 'new' ? 'new' : editing.item.name}`}
      configId={configId} revision={snapshot.revision} item={editing.item}
      onClose={() => setEditing(null)} onSaved={saved} onDirtyChange={onDirtyChange} />}
    {directEdit && editing?.kind === 'wg' && snapshot && <BlazeCoreWireGuardDialog
      key={`wg:${editing.item === 'new' ? String(editing.newAmnezia) : editing.item.name}`}
      configId={configId} revision={snapshot.revision} item={editing.item} newAmnezia={editing.newAmnezia}
      onClose={() => setEditing(null)} onSaved={saved} onDirtyChange={onDirtyChange}
      onBindPeerPreset={(name, peerIndex, field) => {
        setEditing(null)
        onBindWgPeerPreset(name, peerIndex, field)
      }} />}
    {directEdit && editing?.kind === 'reality' && snapshot && <BlazeCoreRealityDialog
      key={`reality:${editing.item === 'new' ? 'new' : editing.item.name}`}
      configId={configId} revision={snapshot.revision} item={editing.item}
      onClose={() => setEditing(null)} onSaved={saved} onDirtyChange={onDirtyChange} />}
    {canEdit && editing?.kind === 'reality-targets' && snapshot && <BlazeCoreRealityTargetsDialog
      key={`reality-targets:${editing.item.name}`}
      configId={configId} revision={snapshot.revision} item={editing.item}
      protectedSnapshot={protectedSnapshot} protectedDraft={protectedDraft}
      onProtectedSnapshot={onProtectedSnapshot} onProtectedDraftChange={onProtectedDraftChange}
      onClose={() => setEditing(null)} onDirtyChange={onDirtyChange} />}
    <NativeEntryRemoveDialog configId={configId} revision={sourceRevision} target={directEdit ? removeEntry : null}
      onClose={() => setRemoveEntry(null)} onDeleted={() => {
        setRemoveEntry(null)
        void load()
        onSaved()
      }} />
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
