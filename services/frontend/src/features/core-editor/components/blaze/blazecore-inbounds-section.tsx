import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CoreEditorDataTable } from '@/features/core-editor/components/shared/core-editor-data-table'
import { $fetch } from '@/service/http'
import { nativeInboundRows, type NativeInboundRow } from './inbound-list'
import { BlazeCoreLocalProxyDialog, type ProxyEntry } from './local-proxy-editor'
import { BlazeCoreXhttpDialog, type XhttpListener } from './xhttp-editor'

type Snapshot = { revision: number; proxies: ProxyEntry[]; xhttp: XhttpListener[] }
type ActiveDialog =
  | { kind: 'local'; item: ProxyEntry | 'new'; newKind?: ProxyEntry['kind'] }
  | { kind: 'xhttp'; item: XhttpListener | 'new' }

const columns: ColumnDef<NativeInboundRow, unknown>[] = [
  { accessorKey: 'name', header: 'Название', cell: ({ row }) => <span className="break-all font-medium">{row.original.name}</span> },
  { accessorKey: 'protocol', header: 'Протокол', cell: ({ row }) => <span className="text-xs">{row.original.protocol}</span> },
  { accessorKey: 'address', header: 'Адрес', cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.address}</span> },
  { accessorKey: 'detail', header: 'Настройки', cell: ({ row }) => <span className="break-words text-xs text-muted-foreground">{row.original.detail}</span> },
]

/** Single PasarGuard inbound list with protected native protocol adapters. */
export function BlazeCoreInboundsSection({ configId, sourceRevision, nativeSummary, onSaved, onDirtyChange }: {
  configId: string
  sourceRevision: number
  nativeSummary: { listener_count?: number; names?: string[] } | null
  onSaved: () => void
  onDirtyChange: (dirty: boolean) => void
}) {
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
    try {
      const [proxies, xhttp] = await Promise.all([
        $fetch<{ revision: number; items: ProxyEntry[] }>(`${url}/local-proxies`),
        $fetch<{ revision: number; items: XhttpListener[] }>(`${url}/xhttp-listeners`),
      ])
      // Independent concurrent reads must refer to the same protected document revision.
      if (proxies.revision !== xhttp.revision) throw new Error('Native document changed during read')
      if (request === readSequence.current) setSnapshot({ revision: proxies.revision, proxies: proxies.items, xhttp: xhttp.items })
    } catch {
      if (request === readSequence.current) { setError(true); setSnapshot(null) }
    } finally { if (request === readSequence.current) setLoading(false) }
  }, [url])
  useEffect(() => {
    void load()
    return () => { readSequence.current++ }
  }, [load, sourceRevision])

  const rows = useMemo(() => snapshot
    ? nativeInboundRows(snapshot.proxies, snapshot.xhttp, nativeSummary?.names ?? []) : [],
    [snapshot, nativeSummary])

  function openRow(row: NativeInboundRow) {
    if (!snapshot) return
    if (row.kind === 'other') { setInspect(row); return }
    if (row.kind === 'local') {
      const item = snapshot.proxies.find(entry => entry.name === row.name)
      if (item) setEditing({ kind: 'local', item })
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

  return <section className="min-w-0 space-y-3" aria-label="Входящие соединения BlazeCore">
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-base font-semibold">Входящие соединения</h2>
        <p className="text-xs text-muted-foreground">Нативные listener’ы выбранной конфигурации. Сохранение не применяет изменения к Node.</p>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={loading || !!editing} onClick={() => void load()}>
        <RefreshCw className="me-2 size-4" aria-hidden />Обновить список
      </Button>
    </div>
    {error && <div role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">
      Не удалось получить согласованную ревизию native-конфигурации. Повторите загрузку.
    </div>}
    {loading && <p role="status" className="text-sm text-muted-foreground">Загрузка native inbound…</p>}
    {snapshot && !loading && <>
      <CoreEditorDataTable columns={columns} data={rows}
        getRowId={entry => entry.name} getSearchableText={entry => `${entry.name} ${entry.protocol} ${entry.address} ${entry.detail}`}
        onRowClick={openRow} canEditRow={row => row.editable} enableSelection={false}
        getRowActions={row => row.editable ? [] : [{ key: 'info', label: 'Почему недоступно', onSelect: () => setInspect(row) }]}
        emptyLabel="В документе пока нет входящих соединений." searchPlaceholder="Поиск inbound…"
        toolbarActions={<DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="sm"><Plus className="me-2 size-4" aria-hidden />Добавить inbound</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'local', item: 'new', newKind: 'mixed' })}>Mixed (HTTP + SOCKS5)</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'local', item: 'new', newKind: 'socks' })}>SOCKS5</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setEditing({ kind: 'xhttp', item: 'new' })}>VLESS / XHTTP (packet-up)</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>}
      />
      {(nativeSummary?.listener_count ?? rows.length) > rows.length && <p role="status" className="text-xs text-muted-foreground">
        Сохранено native listener’ов: {nativeSummary?.listener_count}. Полный список можно просмотреть после загрузки актуальной ревизии.
      </p>}
      {snapshot.revision !== sourceRevision && <p role="status" className="text-xs text-muted-foreground">
        Получена ревизия v{snapshot.revision}; заголовок документа обновится после повторной загрузки.
      </p>}
    </>}
    {editing?.kind === 'local' && snapshot && <BlazeCoreLocalProxyDialog
      key={`local:${editing.item === 'new' ? editing.newKind : editing.item.name}`}
      configId={configId} revision={snapshot.revision} item={editing.item} kind={editing.newKind}
      onClose={() => setEditing(null)} onSaved={saved} onDirtyChange={onDirtyChange} />}
    {editing?.kind === 'xhttp' && snapshot && <BlazeCoreXhttpDialog
      key={`xhttp:${editing.item === 'new' ? 'new' : editing.item.name}`}
      configId={configId} revision={snapshot.revision} item={editing.item}
      onClose={() => setEditing(null)} onSaved={saved} onDirtyChange={onDirtyChange} />}
    <Dialog open={inspect !== null} onOpenChange={open => { if (!open) setInspect(null) }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Нативный inbound: {inspect?.name}</DialogTitle>
          <DialogDescription>Этот listener сохранён в защищённом документе, но для его протокола ещё нет совместимого безопасного редактора. Применённые настройки и ключи не изменены.</DialogDescription>
        </DialogHeader>
        <DialogFooter><Button type="button" variant="outline" onClick={() => setInspect(null)}>Закрыть</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
}
