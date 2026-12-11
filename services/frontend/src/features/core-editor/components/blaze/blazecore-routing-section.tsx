import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { ArrowRight, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CoreEditorDataTable } from '@/features/core-editor/components/shared/core-editor-data-table'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import { $fetch } from '@/service/http'
import { nativeRoutingChoice, nativeRoutingDestination, nativeRoutingUpdate } from './routing-links'
import type { NativeInboundRoute, NativeRoutingGraph } from './routing-links'

/** A credential-free, PasarGuard-style routing-link editor for native BlazeCore. */
export function BlazeCoreRoutingSection({ configId, revision, canEdit, onSaved, onDirtyChange }: {
  configId: string
  revision: number
  canEdit: boolean
  onSaved: () => void
  onDirtyChange: (dirty: boolean) => void
}) {
  const [graph, setGraph] = useState<NativeRoutingGraph | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [selected, setSelected] = useState<NativeInboundRoute | null>(null)
  const [target, setTarget] = useState('')
  const [baseline, setBaseline] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState(false)
  const [inspection, setInspection] = useState<NativeInboundRoute | null>(null)
  const requests = useRef(0)
  const endpoint = `/api/core-configurations/blazecore/${configId}/routing-links`

  const refresh = useCallback(async () => {
    const request = ++requests.current
    setLoading(true)
    setError(false)
    try {
      const next = await $fetch<NativeRoutingGraph>(endpoint, { retry: 0 })
      if (request === requests.current) setGraph(next)
    } catch { if (request === requests.current) { setError(true); setGraph(null) } }
    finally { if (request === requests.current) setLoading(false) }
  }, [endpoint])
  useEffect(() => {
    void refresh()
    return () => { requests.current += 1 }
  }, [refresh, revision])

  const draftDirty = selected !== null && target !== baseline
  useEffect(() => { onDirtyChange(draftDirty) }, [draftDirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])

  const columns = useMemo((): ColumnDef<NativeInboundRoute, unknown>[] => [
    { accessorKey: 'name', header: 'Входящий listener', cell: ({ row }) => <span className="break-all font-medium">{row.original.name}</span> },
    { accessorKey: 'protocol', header: 'Протокол', cell: ({ row }) => <Badge variant="outline">{row.original.protocol.toUpperCase()}</Badge> },
    { id: 'arrow', header: 'Путь', cell: () => <ArrowRight className="size-4 text-muted-foreground" aria-label="направляется" /> },
    { id: 'destination', header: 'Исходящая цепочка', cell: ({ row }) => <span className="break-words text-sm">{nativeRoutingDestination(row.original, graph?.groups ?? [])}</span> },
  ], [graph?.groups])

  function openRow(item: NativeInboundRoute) {
    if (!canEdit) return
    if (!item.editable) { setInspection(item); return }
    const initial = nativeRoutingChoice(item)
    setBaseline(initial)
    setTarget(initial)
    setSelected(item)
  }
  const chosenGroup = graph?.groups.find(group => `group:${group.name}` === target)
  const validTarget = !!nativeRoutingUpdate(graph?.revision ?? 0, target, graph?.groups ?? [])
  const canSave = canEdit && !pending && !!selected && !!graph && graph.revision === revision && !loading && target !== baseline && validTarget

  async function save() {
    setConfirm(false)
    if (!canSave || !selected || !graph) return
    setPending(true)
    try {
      const body = nativeRoutingUpdate(graph.revision, target, graph.groups)
      if (!body) return
      await $fetch(`${endpoint}/${encodeURIComponent(selected.name)}`, { method: 'PATCH', body })
      setSelected(null)
      toast.success('Маршрут сохранён в конфигурации. Работающий Node не изменён.')
      await refresh()
      onSaved()
    } catch { toast.error('Не удалось сохранить маршрут. Проверьте ревизию и выбранную исходящую группу.') }
    finally { setPending(false) }
  }

  return <section className="space-y-4" aria-label="Маршрутизация BlazeCore">
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-base font-semibold">Связи маршрутизации</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Подключите WireGuard или другой входящий listener к существующей исходящей группе BlazeCore — например, REALITY/VLESS или WireGuard. Это сохраняет документ, но не применяет его на Node.
        </p>
      </div>
      <Button type="button" variant="outline" size="sm" disabled={loading || !!selected || pending} onClick={() => void refresh()}>
        <RefreshCw className="me-2 size-4" aria-hidden />Обновить
      </Button>
    </div>
    {loading && <p role="status" className="text-sm text-muted-foreground">Загрузка связей…</p>}
    {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">Не удалось загрузить сохранённые маршруты. Повторите запрос.</p>}
    {graph && !loading && <>
      <div className="flex flex-wrap gap-2 text-xs">
        <Badge variant="outline">Входящие: {graph.inbounds.length}</Badge>
        <Badge variant="outline">Исходящие группы: {graph.groups.length}</Badge>
        <Badge variant="outline">Документ v{graph.revision}</Badge>
      </div>
      {!graph.groups.length && <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
        В документе нет исходящих групп. Их нужно настроить в нативной конфигурации BlazeCore. Пока можно использовать DIRECT, но не назначать несуществующий выход.
      </p>}
      <CoreEditorDataTable columns={columns} data={graph.inbounds}
        getRowId={entry => entry.name} getSearchableText={entry => `${entry.name} ${entry.protocol} ${entry.group_name ?? ''}`}
        enableSelection={false} onRowClick={openRow} canEditRow={row => canEdit && row.editable}
        getRowActions={row => !row.editable ? [{ key: 'inspect', label: 'Почему недоступно', onSelect: () => setInspection(row) }] : []}
        searchPlaceholder="Поиск входящих и маршрутов…" emptyLabel="В документе пока нет входящих listener’ов." />
      {!!graph.groups.length && <div className="space-y-2 border-t pt-3">
        <h3 className="text-sm font-semibold">Сохранённые исходящие группы</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {graph.groups.map(group => <div key={group.name} className="min-w-0 rounded-md border px-3 py-2 text-sm">
            <span className="break-all font-medium">{group.name}</span>
            <p className="break-words text-xs text-muted-foreground">{group.protocols.join(' → ') || group.strategy} · {group.strategy}</p>
          </div>)}
        </div>
      </div>}
      {graph.revision !== revision && <p role="status" className="text-xs text-muted-foreground">Ревизия списка отличается от заголовка; обновите документ перед редактированием.</p>}
    </>}
    {selected && <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !pending) setSelected(null) }}
      title={`Маршрут: ${selected.name}`} description="Меняется только одиночное правило allow для выбранного listener. Маски WireGuard, другие правила и защищённые поля сохраняются."
      showDescription inlinePersistValidation={false} size="md"
      initialData={baseline} getCurrentData={() => target}
      footerExtra={<Button type="button" disabled={!canSave} onClick={() => setConfirm(true)}>
        {pending ? 'Сохранение…' : 'Изменить маршрут'}
      </Button>}>
      <div className="space-y-3">
        <label className="block space-y-2 text-sm"><span>Исходящее направление</span>
          <Select value={target} onValueChange={setTarget} disabled={pending}>
            <SelectTrigger aria-label="Исходящее направление"><SelectValue placeholder="Выберите выход" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="direct">DIRECT — напрямую</SelectItem>
              {graph?.groups.map(group => <SelectItem key={group.name} value={`group:${group.name}`}>
                {group.name} · {group.protocols.join(' / ') || group.strategy}
              </SelectItem>)}
            </SelectContent>
          </Select>
        </label>
        <p className="text-xs text-muted-foreground">{selected.protocol.toUpperCase()} inbound <ArrowRight className="inline size-3" /> {target === 'direct' ? 'DIRECT' : chosenGroup ? `${chosenGroup.name} (${chosenGroup.protocols.join(' / ')})` : 'Выберите группу'}</p>
        {selected.missing_group && <p role="alert" className="text-xs text-destructive">Прежняя исходящая группа больше не найдена в документе.</p>}
      </div>
    </CoreEditorFormDialog>}
    <AlertDialog open={confirm} onOpenChange={setConfirm}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Сохранить новую связь маршрута?</AlertDialogTitle>
          <AlertDialogDescription>
            {selected?.name} → {target === 'direct' ? 'DIRECT' : chosenGroup?.name}. Изменится только сохранённая конфигурация BlazeCore; работающие серверы не перезапускаются и не переключаются автоматически.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Отмена</AlertDialogCancel>
          <AlertDialogAction disabled={!canSave} onClick={event => { event.preventDefault(); void save() }}>Сохранить документ</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={inspection !== null} onOpenChange={open => { if (!open) setInspection(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Сложное правило: {inspection?.name}</AlertDialogTitle>
          <AlertDialogDescription>
            В этом listener несколько правил или нестандартная исходящая цепочка. Простой селектор не изменяет такую конфигурацию, чтобы не потерять условия и права доступа. Нативный редактор BlazeCore остаётся доступен отдельно.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Закрыть</AlertDialogCancel></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
}
