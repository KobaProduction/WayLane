import { useCallback, useEffect, useState } from 'react'
import { Link, useBeforeUnload, useBlocker, useNavigate, useParams, useSearchParams } from 'react-router'
import { ArrowDownToLine, ArrowLeft, RefreshCw, Server, Waypoints } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { CoreEditorFrame } from '@/features/core-editor/components/shell/core-editor-layout'
import { CoreEditorSectionTabs } from '@/features/core-editor/components/shell/core-section-sidebar'
import { BlazeCoreInboundsSection } from '@/features/core-editor/components/blaze/blazecore-inbounds-section'
import { BlazeCoreRoutingSection } from '@/features/core-editor/components/blaze/blazecore-routing-section'
import { useAdmin } from '@/hooks/use-admin'
import { $fetch } from '@/service/http'
import { hasPermission } from '@/utils/rbac'

type Saved = {
  id: string
  name: string
  revision: number
  native_summary: { listener_count?: number; names?: string[] }
}
type Assignment = {
  node_uuid: string
  display_name: string
  source_config_revision: number
  profile_revision: number
  applied_revision: number
  status: string
}

/** BlazeCore uses its native encrypted graph; this page reuses the PasarGuard editor shell, not Xray JSON conversion. */
export default function BlazeCoreDocumentPage() {
  const { coreId } = useParams<{ coreId: string }>()
  const navigate = useNavigate()
  const { admin } = useAdmin()
  const canEdit = hasPermission(admin, 'cores', 'update')
  const canReadNodes = hasPermission(admin, 'nodes', 'read')
  const [params, setParams] = useSearchParams()
  const tab = canReadNodes && params.get('tab') === 'assignments' ? 'assignments' : params.get('tab') === 'routing' ? 'routing' : 'inbounds'
  const [saved, setSaved] = useState<Saved | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [editorDirty, setEditorDirty] = useState(false)
  const [assignments, setAssignments] = useState<Assignment[]>([])
  const [assignmentsLoading, setAssignmentsLoading] = useState(false)
  const [assignmentsError, setAssignmentsError] = useState(false)
  const url = `/api/core-configurations/blazecore/${coreId}`

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try { setSaved(await $fetch<Saved>(url)) }
    catch { setLoadError(true) }
    finally { setLoading(false) }
  }, [url])
  useEffect(() => { void load() }, [load])

  const refreshAssignments = useCallback(async () => {
    if (!canReadNodes) return
    setAssignmentsLoading(true)
    setAssignmentsError(false)
    try { setAssignments((await $fetch<{ items: Assignment[] }>(`${url}/assignments`)).items) }
    catch { setAssignmentsError(true); setAssignments([]) }
    finally { setAssignmentsLoading(false) }
  }, [canReadNodes, url])
  useEffect(() => { if (tab === 'assignments') void refreshAssignments() }, [tab, refreshAssignments])

  const blocker = useBlocker(({ currentLocation, nextLocation }) => editorDirty &&
    (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search))
  useBeforeUnload(useCallback(event => {
    if (editorDirty) { event.preventDefault(); event.returnValue = '' }
  }, [editorDirty]))

  function selectTab(next: string) {
    if (editorDirty || next === tab) return
    setParams(previous => {
      const query = new URLSearchParams(previous)
      if (next === 'assignments' || next === 'routing') query.set('tab', next)
      else query.delete('tab')
      return query
    })
  }

  const header = <div className="flex min-w-0 flex-wrap items-start gap-3">
    <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label="Назад к VPN-конфигурациям"
      onClick={() => navigate('/nodes/cores?engine=blazecore')}><ArrowLeft className="size-5" /></Button>
    <div className="min-w-0 flex-1">
      <h1 className="break-words text-lg font-semibold">{saved?.name ?? 'Конфигурация BlazeCore'}</h1>
      <p className="text-xs text-muted-foreground">BlazeCore · {saved ? `документ v${saved.revision}` : 'сохранённая конфигурация'} · не применяется к Node автоматически</p>
    </div>
    <Button variant="outline" size="sm" disabled={loading || editorDirty} onClick={() => void load()}>
      <RefreshCw className="me-2 size-4" aria-hidden />Обновить
    </Button>
  </div>

  const main = <div className="space-y-4">
    {loadError && <div role="alert" className="space-y-3 rounded-md border border-destructive/40 p-4 text-sm">
      <p>Не удалось открыть сохранённую конфигурацию. Документ удалён или недоступен.</p>
      <Button type="button" variant="outline" size="sm" onClick={() => void load()}>Повторить запрос</Button>
    </div>}
    {loading && !saved && <p role="status" className="text-sm text-muted-foreground">Загрузка конфигурации…</p>}
    {saved && !loadError && tab === 'inbounds' && <>
      {canEdit ? <BlazeCoreInboundsSection key={saved.id} configId={saved.id}
        sourceRevision={saved.revision} nativeSummary={saved.native_summary}
        onDirtyChange={setEditorDirty} onSaved={() => void load()} /> : <section className="space-y-3 rounded-md border p-4 text-sm">
        <p className="text-muted-foreground">Для изменения требуется право редактирования Core. Доступно безопасное описание документа.</p>
        <p>Native listener’ы: {saved.native_summary?.listener_count ?? 0}</p>
        {!!saved.native_summary?.names?.length && <ul className="list-inside list-disc break-all text-muted-foreground">
          {saved.native_summary.names.map(name => <li key={name}>{name}</li>)}
        </ul>}
      </section>}
    </>}
    {saved && !loadError && tab === 'routing' && <BlazeCoreRoutingSection key={saved.id}
      configId={saved.id} revision={saved.revision} canEdit={canEdit}
      onDirtyChange={setEditorDirty} onSaved={() => void load()} />}
    {saved && !loadError && tab === 'assignments' && canReadNodes && <section className="space-y-3" aria-label="Использование конфигурации">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">Назначенные серверы</h2>
        <Button type="button" size="sm" variant="outline" disabled={assignmentsLoading} onClick={() => void refreshAssignments()}>Обновить назначения</Button>
      </div>
      {assignmentsLoading && <p role="status" className="text-sm text-muted-foreground">Загрузка назначений…</p>}
      {assignmentsError && <p role="alert" className="text-sm text-destructive">Не удалось загрузить назначения.</p>}
      {!assignmentsLoading && !assignmentsError && assignments.length === 0 && <p className="rounded-md border p-4 text-sm text-muted-foreground">Документ ещё не назначен ни одному Node.</p>}
      {!assignmentsLoading && !assignmentsError && assignments.map(item => <div key={item.node_uuid} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm">
        <Link className="break-words font-medium text-primary hover:underline" to={`/nodes/registry/${item.node_uuid}`}>{item.display_name}</Link>
        <span className="text-xs text-muted-foreground">Документ v{item.source_config_revision} · Node {item.applied_revision}/{item.profile_revision} · {item.status}</span>
      </div>)}
    </section>}
  </div>

  return <>
    <CoreEditorFrame header={header}
      tabs={<CoreEditorSectionTabs
        active={tab} onSelect={selectTab} label="Разделы редактора BlazeCore"
        items={[
          { id: 'inbounds', label: 'Входящие', icon: ArrowDownToLine, disabled: editorDirty },
          { id: 'routing', label: 'Маршрутизация', icon: Waypoints, disabled: editorDirty },
          ...(canReadNodes ? [{ id: 'assignments', label: 'Назначения', icon: Server, disabled: editorDirty }] : []),
        ]}
      />}
      main={main}
      footer={<div className="border-t px-4 py-3 text-xs text-muted-foreground">
        Сохранение изменяет только документ BlazeCore. Применение к серверу — отдельная операция.
      </div>}
    />
    <AlertDialog open={blocker.state === 'blocked'} onOpenChange={open => { if (!open && blocker.state === 'blocked') blocker.reset() }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Закрыть без сохранения?</AlertDialogTitle>
          <AlertDialogDescription>Изменения в открытой форме ещё не сохранены. Переход приведёт к их потере.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Продолжить редактирование</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={event => {
            event.preventDefault()
            if (blocker.state === 'blocked') blocker.proceed()
          }}>Не сохранять</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}
