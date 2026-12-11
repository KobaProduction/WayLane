import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { Plus, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CoreEditorDataTable } from '@/features/core-editor/components/shared/core-editor-data-table'
import { $fetch } from '@/service/http'
import { nativeInboundRows, type NativeInboundRow } from './inbound-list'
import { BlazeCoreLocalProxyDialog, type ProxyEntry } from './local-proxy-editor'
import type { NativeTemplateType } from '@/features/nodes/components/native-editor-templates'
import { BlazeCoreRealityDialog, type RealityListener } from './reality-editor'
import { BlazeCoreWireGuardDialog, type WireGuardListener } from './wireguard-editor'
import { BlazeCoreXhttpDialog, type XhttpListener } from './xhttp-editor'

type Snapshot = { revision: number; proxies: ProxyEntry[]; xhttp: XhttpListener[]; wireguard: WireGuardListener[]; reality: RealityListener[] }
type ActiveDialog =
  | { kind: 'local'; item: ProxyEntry | 'new'; newKind?: ProxyEntry['kind'] }
  | { kind: 'xhttp'; item: XhttpListener | 'new' }
  | { kind: 'wg'; item: WireGuardListener | 'new'; newAmnezia?: boolean }
  | { kind: 'reality'; item: RealityListener | 'new' }


/** Single PasarGuard inbound list with protected native protocol adapters. */
export function BlazeCoreInboundsSection({ configId, sourceRevision, nativeSummary, canEdit, onSaved, onDirtyChange, onCreateTemplate, onBindPreset }: {
  configId: string
  sourceRevision: number
  nativeSummary: { listener_count?: number; names?: string[] } | null
  canEdit: boolean
  onSaved: () => void
  onDirtyChange: (dirty: boolean) => void
  onCreateTemplate: (template: NativeTemplateType) => void
  onBindPreset: (entryName: string, fieldPath: '/protocol/password' | '/protocol/private_key') => void
}) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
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
  const readSequence = useRef(0)
  const url = `/api/core-configurations/blazecore/${configId}`

  const load = useCallback(async () => {
    const request = ++readSequence.current
    setLoading(true)
    setError(false)
    if (!canEdit) {
      // cores.read may see safe summary names, but typed editor projections require
      // cores.update. Never issue privileged private metadata queries for read-only roles.
      setSnapshot({ revision: sourceRevision, proxies: [], xhttp: [], wireguard: [], reality: [] })
      setLoading(false)
      return
    }
    try {
      const [proxies, xhttp, wireguard, reality] = await Promise.all([
        $fetch<{ revision: number; items: ProxyEntry[] }>(`${url}/local-proxies`),
        $fetch<{ revision: number; items: XhttpListener[] }>(`${url}/xhttp-listeners`),
        $fetch<{ revision: number; items: WireGuardListener[] }>(`${url}/wireguard-listeners`),
        $fetch<{ revision: number; items: RealityListener[] }>(`${url}/reality-listeners`),
      ])
      // Independent concurrent reads must refer to the same protected document revision.
      if (proxies.revision !== xhttp.revision || proxies.revision !== wireguard.revision || proxies.revision !== reality.revision) throw new Error('Native document changed during read')
      if (request === readSequence.current) setSnapshot({ revision: proxies.revision, proxies: proxies.items, xhttp: xhttp.items, wireguard: wireguard.items, reality: reality.items })
    } catch {
      if (request === readSequence.current) { setError(true); setSnapshot(null) }
    } finally { if (request === readSequence.current) setLoading(false) }
  }, [url, canEdit, sourceRevision])
  useEffect(() => {
    void load()
    return () => { readSequence.current++ }
  }, [load, sourceRevision])

  const rows = useMemo(() => snapshot
    ? nativeInboundRows(snapshot.proxies, snapshot.xhttp, nativeSummary?.names ?? [], snapshot.wireguard, snapshot.reality, tr) : [],
    [snapshot, nativeSummary, t])

  function openRow(row: NativeInboundRow) {
    if (!snapshot) return
    if (!canEdit) { setInspect(row); return }
    if (row.kind === 'other') { setInspect(row); return }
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
        onRowClick={openRow} canEditRow={row => canEdit && row.editable} enableSelection={false}
        getRowActions={row => {
          if (canEdit && row.editable && (row.kind === 'local' || row.kind === 'wg')) {
            return [{ key: 'bind-preset', label: tr('presetLinkToField'),
              onSelect: () => onBindPreset(row.name, row.kind === 'wg' ? '/protocol/private_key' : '/protocol/password') }]
          }
          return !row.editable ? [{ key: 'info', label: tr('routeWhyDisabled'), onSelect: () => setInspect(row) }] : []
        }}
        emptyLabel={tr('inboundEmpty')} searchPlaceholder={tr('inboundSearch')}
        toolbarActions={canEdit ? <DropdownMenu>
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
    {canEdit && editing?.kind === 'local' && snapshot && <BlazeCoreLocalProxyDialog
      key={`local:${editing.item === 'new' ? editing.newKind : editing.item.name}`}
      configId={configId} revision={snapshot.revision} item={editing.item} kind={editing.newKind}
      onClose={() => setEditing(null)} onSaved={saved} onDirtyChange={onDirtyChange} />}
    {canEdit && editing?.kind === 'xhttp' && snapshot && <BlazeCoreXhttpDialog
      key={`xhttp:${editing.item === 'new' ? 'new' : editing.item.name}`}
      configId={configId} revision={snapshot.revision} item={editing.item}
      onClose={() => setEditing(null)} onSaved={saved} onDirtyChange={onDirtyChange} />}
    {canEdit && editing?.kind === 'wg' && snapshot && <BlazeCoreWireGuardDialog
      key={`wg:${editing.item === 'new' ? String(editing.newAmnezia) : editing.item.name}`}
      configId={configId} revision={snapshot.revision} item={editing.item} newAmnezia={editing.newAmnezia}
      onClose={() => setEditing(null)} onSaved={saved} onDirtyChange={onDirtyChange} />}
    {canEdit && editing?.kind === 'reality' && snapshot && <BlazeCoreRealityDialog
      key={`reality:${editing.item === 'new' ? 'new' : editing.item.name}`}
      configId={configId} revision={snapshot.revision} item={editing.item}
      onClose={() => setEditing(null)} onSaved={saved} onDirtyChange={onDirtyChange} />}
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
