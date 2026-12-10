import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useBeforeUnload, useBlocker, useSearchParams } from 'react-router'
import { ArrowLeft, Copy, EllipsisVertical, Pencil, Plus, RefreshCw, Search, Server, Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import BlazeCoreLocalProxyEditor from './blazecore-local-proxy-editor'
import BlazeCoreXhttpEditor from './blazecore-xhttp-editor'
import { filterSavedDocuments, selectSavedDocument } from './blazecore-catalog-utils'
import { $fetch } from '@/service/http'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'

type Saved = {
  id: string
  name: string
  revision: number
  native_summary: { listener_count?: number; names?: string[] }
  updated_at: string
}
type NodeChoice = { node_uuid: string; display_name: string; status: string }
type Assignment = {
  node_uuid: string
  display_name: string
  source_config_revision: number
  profile_revision: number
  applied_revision: number
  status: string
}
type CreateMode = 'blank' | 'from-node'
type DocumentAction = { kind: 'copy' | 'rename' | 'delete'; item: Saved }
const library = '/api/core-configurations/blazecore'

function DocumentRow({ item, canEdit, canCopy, canDelete, canReadNodes, onOpen, onUsage, onAction }: {
  item: Saved
  canEdit: boolean
  canCopy: boolean
  canDelete: boolean
  canReadNodes: boolean
  onOpen: () => void
  onUsage: () => void
  onAction: (kind: DocumentAction['kind']) => void
}) {
  return <div className="flex min-w-0 flex-col gap-3 border-b px-3 py-3 last:border-b-0 hover:bg-muted/20 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
    <div className="min-w-0 flex-1">
      <button type="button" className="max-w-full text-start font-medium text-foreground hover:text-primary hover:underline underline-offset-2 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" onClick={onOpen}>
        <span className="break-words">{item.name}</span>
      </button>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>BlazeCore</span>
        <span className="tabular-nums">Ревизия v{item.revision}</span>
        <span className="tabular-nums">Inbound: {item.native_summary?.listener_count ?? 0}</span>
      </div>
    </div>
    <div className="flex shrink-0 items-center gap-1 self-end sm:self-auto">
      <Button type="button" variant="outline" size="sm" onClick={onOpen}>{canEdit ? 'Открыть редактор' : 'Просмотреть'}</Button>
      {(canEdit || canCopy || canDelete || canReadNodes) && <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon" aria-label={`Действия с конфигурацией ${item.name}`}>
            <EllipsisVertical className="size-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {canReadNodes && <DropdownMenuItem onSelect={onUsage}><Users className="size-4" />Где используется</DropdownMenuItem>}
          {canReadNodes && <DropdownMenuItem asChild><Link to="/nodes"><Server className="size-4" />Перейти к серверам</Link></DropdownMenuItem>}
          {(canReadNodes && (canEdit || canCopy || canDelete)) && <DropdownMenuSeparator />}
          {canEdit && <DropdownMenuItem onSelect={() => onAction('rename')}><Pencil className="size-4" />Переименовать</DropdownMenuItem>}
          {canCopy && <DropdownMenuItem onSelect={() => onAction('copy')}><Copy className="size-4" />Создать копию</DropdownMenuItem>}
          {canDelete && <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => onAction('delete')}><Trash2 className="size-4" />Удалить</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>}
    </div>
  </div>
}

/** A saved Core document workspace, independent from the running Node. */
export default function BlazeCoreSavedCatalog() {
  const { admin } = useAdmin()
  const canCreate = hasPermission(admin, 'cores', 'create')
  const canReadNodes = hasPermission(admin, 'nodes', 'read')
  const canEdit = hasPermission(admin, 'cores', 'update')
  const canCopy = canCreate && hasPermission(admin, 'cores', 'read')
  const canDelete = hasPermission(admin, 'cores', 'delete')
  const canCapture = canCreate && canReadNodes
  const [items, setItems] = useState<Saved[]>([])
  const [nodes, setNodes] = useState<NodeChoice[]>([])
  const [search, setSearch] = useState('')
  const [createMode, setCreateMode] = useState<CreateMode | null>(null)
  const [nodeId, setNodeId] = useState('')
  const [name, setName] = useState('')
  const [searchParams, setSearchParams] = useSearchParams()
  const selectedConfigId = searchParams.get('config')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const [action, setAction] = useState<DocumentAction | null>(null)
  const [actionName, setActionName] = useState('')
  const [usageId, setUsageId] = useState<string | null>(null)
  const [usageRows, setUsageRows] = useState<Assignment[]>([])
  const [usageLoading, setUsageLoading] = useState(false)
  const [usageError, setUsageError] = useState(false)
  const [proxyDirty, setProxyDirty] = useState(false)
  const [xhttpDirty, setXhttpDirty] = useState(false)
  const [xhttpCount, setXhttpCount] = useState<number | null>(null)
  const editorDirty = proxyDirty || xhttpDirty
  const blocker = useBlocker(({ currentLocation, nextLocation }) => editorDirty && (
    currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search
  ))
  useBeforeUnload(useCallback(event => {
    if (editorDirty) { event.preventDefault(); event.returnValue = '' }
  }, [editorDirty]))
  const selected = items.find(item => item.id === selectedConfigId)
  const visible = useMemo(() => filterSavedDocuments(items, search), [items, search])

  const load = useCallback(async () => {
    setLoading(true)
    setError(false)
    try {
      const [configs, available] = await Promise.all([
        $fetch<{ items: Saved[] }>(library),
        canCapture ? $fetch<{ nodes: NodeChoice[] }>('/api/node-registry/nodes') : Promise.resolve({ nodes: [] }),
      ])
      setItems(configs.items)
      setNodes(available.nodes.filter(node => node.status === 'approved'))
    } catch { setError(true) }
    finally { setLoading(false) }
  }, [canCapture])
  useEffect(() => { void load() }, [load])

  function chooseConfig(id: string | null) {
    setSearchParams(current => selectSavedDocument(current, id))
  }
  function showCreate(mode: CreateMode) {
    setCreateMode(mode)
    setNodeId('')
    setName('')
  }
  async function createDocument() {
    if (!createMode || !name.trim() || saving || (createMode === 'from-node' && !nodeId)) return
    setSaving(true)
    try {
      const created = await $fetch<{ id: string }>(createMode === 'blank' ? library : `${library}/from-node`, {
        method: 'POST', body: createMode === 'blank' ? { name: name.trim() } : { node_uuid: nodeId, name: name.trim() },
      })
      setCreateMode(null)
      toast.success('Конфигурация сохранена в каталоге, без изменения Node.')
      await load()
      chooseConfig(created.id)
    } catch { toast.error('Не удалось создать документ. Проверьте имя и исходный профиль.') }
    finally { setSaving(false) }
  }
  function startAction(kind: DocumentAction['kind'], item: Saved) {
    setAction({ kind, item })
    setActionName(kind === 'copy' ? `${item.name} — копия` : kind === 'rename' ? item.name : '')
  }
  async function performAction() {
    if (!action || saving) return
    const { item, kind } = action
    if (kind !== 'delete' && !actionName.trim()) return
    setSaving(true)
    try {
      if (kind === 'copy') {
        const result = await $fetch<{ id: string }>(`${library}/${item.id}/copy`, {
          method: 'POST', body: { expected_revision: item.revision, name: actionName.trim() },
        })
        await load()
        chooseConfig(result.id)
      } else if (kind === 'rename') {
        await $fetch(`${library}/${item.id}`, { method: 'PATCH', body: { expected_revision: item.revision, name: actionName.trim() } })
        await load()
      } else {
        await $fetch(`${library}/${item.id}?expected_revision=${item.revision}`, { method: 'DELETE' })
        if (selectedConfigId === item.id) chooseConfig(null)
        if (usageId === item.id) setUsageId(null)
        await load()
      }
      toast.success(kind === 'delete' ? 'Неиспользуемый документ удалён.' : 'Изменения сохранены в каталоге. Node не изменён.')
      setAction(null)
    } catch {
      toast.error(kind === 'delete'
        ? 'Нельзя удалить назначенный или изменённый документ. Проверьте использование и ревизию.'
        : 'Не удалось сохранить: проверьте имя и ревизию документа.')
    } finally { setSaving(false) }
  }
  async function inspectAssignments(item: Saved) {
    if (!canReadNodes || usageLoading) return
    if (usageId === item.id) { setUsageId(null); return }
    setUsageId(item.id)
    setUsageLoading(true)
    setUsageError(false)
    setUsageRows([])
    try {
      const response = await $fetch<{ items: Assignment[] }>(`${library}/${item.id}/assignments`)
      setUsageRows(response.items)
    } catch { setUsageError(true) }
    finally { setUsageLoading(false) }
  }

  return <section className="min-w-0 space-y-4" aria-label="Каталог конфигураций BlazeCore">
    {selected && !error ? <div className="space-y-4">
      <div className="flex min-w-0 flex-wrap items-start gap-3 border-b pb-3">
        <Button type="button" variant="outline" size="icon" aria-label="Назад к каталогу конфигураций" onClick={() => chooseConfig(null)}>
          <ArrowLeft className="size-4" aria-hidden="true" />
        </Button>
        <div className="min-w-0 flex-1">
          <h2 className="break-words text-lg font-semibold">{selected.name}</h2>
          <p className="text-xs text-muted-foreground">BlazeCore · документ v{selected.revision} · изменения не применяются к Node автоматически.</p>
        </div>
        <Button variant="outline" size="sm" disabled={loading || editorDirty} onClick={() => void load()}><RefreshCw className="me-2 size-4" />Обновить</Button>
      </div>
      {canEdit ? <div className="space-y-5">
          <BlazeCoreXhttpEditor key={`xhttp:${selected.id}`} configId={selected.id} sourceRevision={selected.revision}
            onCountChange={setXhttpCount} onDirtyChange={setXhttpDirty} onSaved={() => void load()} />
          <div className="border-t pt-4">
            <BlazeCoreLocalProxyEditor key={`proxies:${selected.id}`} configId={selected.id}
              sourceRevision={selected.revision} additionalEditableCount={xhttpCount}
              totalListenerCount={selected.native_summary?.listener_count}
              onDirtyChange={setProxyDirty} onSaved={() => void load()} />
          </div>
        </div>
        : <div className="space-y-2 rounded-md border p-4 text-sm">
          <p className="text-muted-foreground">Нет прав изменения конфигураций. Доступно только описание сохранённого документа.</p>
          <p>Inbound: {selected.native_summary?.listener_count ?? 0}</p>
          {!!selected.native_summary?.names?.length && <ul className="list-inside list-disc break-all text-muted-foreground">{selected.native_summary.names.map(label => <li key={label}>{label}</li>)}</ul>}
        </div>}
    </div> : <>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">Конфигурации BlazeCore</h2>
          <p className="text-sm text-muted-foreground">Сохранённые документы отдельно от серверов. Редактирование не запускает ядро.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" aria-label="Обновить каталог" disabled={loading} onClick={() => void load()}><RefreshCw className="size-4" /></Button>
          {canCreate && <Button type="button" size="sm" onClick={() => showCreate('blank')}><Plus className="me-2 size-4" />Создать документ</Button>}
          {canCapture && <DropdownMenu>
            <DropdownMenuTrigger asChild><Button type="button" size="icon" variant="outline" aria-label="Другие способы создания конфигурации"><EllipsisVertical className="size-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => showCreate('from-node')}><Server className="size-4" />Сохранить с сервера</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>}
        </div>
      </div>
      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input aria-label="Поиск по названию конфигурации или listener" className="ps-9" value={search} onChange={event => setSearch(event.target.value)} placeholder="Поиск конфигурации или listener…" />
      </div>
      {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">Не удалось загрузить каталог. Нажмите «Обновить каталог».</p>}
      {loading && <p role="status" className="text-sm text-muted-foreground">Загрузка конфигураций…</p>}
      {!loading && !error && <div className="overflow-hidden rounded-md border">
        {visible.length ? visible.map(item => <DocumentRow key={item.id} item={item} canEdit={canEdit}
          canCopy={canCopy} canDelete={canDelete} canReadNodes={canReadNodes} onOpen={() => chooseConfig(item.id)}
          onUsage={() => void inspectAssignments(item)} onAction={kind => startAction(kind, item)} />)
          : <p className="p-5 text-sm text-muted-foreground">{items.length ? 'По запросу конфигурации не найдены.' : 'Сохранённых конфигураций пока нет. Создайте документ или сохраните профиль сервера.'}</p>}
      </div>}
      {usageId && <div className="space-y-2 rounded-md border p-3" aria-label="Использование конфигурации">
        <div className="flex items-center justify-between gap-2">
          <h3 className="break-words font-medium">Назначения: {items.find(item => item.id === usageId)?.name ?? 'BlazeCore'}</h3>
          <Button size="sm" variant="ghost" onClick={() => setUsageId(null)}>Закрыть</Button>
        </div>
        {usageLoading && <p role="status" className="text-sm text-muted-foreground">Загрузка назначений…</p>}
        {usageError && <p role="alert" className="text-sm text-destructive">Не удалось загрузить назначения.</p>}
        {!usageLoading && !usageError && usageRows.length === 0 && <p className="text-sm text-muted-foreground">Документ ещё не назначен ни одному Node.</p>}
        {!usageLoading && !usageError && usageRows.map(assignment => <div key={assignment.node_uuid} className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t pt-2 text-sm">
          <Link className="break-all text-primary hover:underline" to={`/nodes/registry/${assignment.node_uuid}`}>{assignment.display_name}</Link>
          <span className="text-muted-foreground">Документ v{assignment.source_config_revision} · Node {assignment.applied_revision}/{assignment.profile_revision} · {assignment.status}</span>
        </div>)}
      </div>}
      {selectedConfigId && !loading && !error && !selected && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 p-3 text-sm text-destructive">
        <span>Документ не найден или был удалён.</span>
        <Button type="button" size="sm" variant="outline" onClick={() => chooseConfig(null)}>Вернуться к каталогу</Button>
      </div>}
    </>}
    <AlertDialog open={blocker.state === 'blocked'} onOpenChange={open => { if (!open && blocker.state === 'blocked') blocker.reset() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Закрыть без сохранения?</AlertDialogTitle>
          <AlertDialogDescription>Введённые в редакторе изменения ещё не сохранены. Если перейти дальше, они будут потеряны.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Продолжить редактирование</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={event => {
            event.preventDefault()
            if (blocker.state === 'blocked') blocker.proceed()
          }}>Не сохранять</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <Dialog open={createMode !== null} onOpenChange={open => { if (!open && !saving) setCreateMode(null) }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{createMode === 'from-node' ? 'Сохранить профиль сервера' : 'Новая конфигурация BlazeCore'}</DialogTitle>
          <DialogDescription>{createMode === 'from-node' ? 'Сохраняется копия применённого профиля Node. Сам сервер не изменяется.' : 'Создаётся независимый документ. Настройте его в редакторе перед назначением на Node.'}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); void createDocument() }}>
          {createMode === 'from-node' && <label className="block space-y-1 text-sm"><span>Сервер-источник</span>
            <select className="h-9 w-full rounded-md border bg-background px-2" value={nodeId} onChange={event => setNodeId(event.target.value)} disabled={saving}>
              <option value="">Выберите сервер</option>
              {nodes.map(node => <option key={node.node_uuid} value={node.node_uuid}>{node.display_name}</option>)}
            </select>
            {!nodes.length && <span className="block text-xs text-muted-foreground">Нет доступных одобренных серверов.</span>}
          </label>}
          <label className="block space-y-1 text-sm"><span>Название конфигурации</span>
            <Input autoFocus maxLength={128} value={name} onChange={event => setName(event.target.value)} disabled={saving} placeholder="Например, Основной BlazeCore" />
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={() => setCreateMode(null)}>Отмена</Button>
            <Button type="submit" disabled={!name.trim() || saving || (createMode === 'from-node' && !nodeId)}>{saving ? 'Сохранение…' : 'Создать документ'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    <Dialog open={action !== null} onOpenChange={open => { if (!open && !saving) setAction(null) }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{action?.kind === 'delete' ? 'Удалить сохранённую конфигурацию?' : action?.kind === 'rename' ? 'Переименовать конфигурацию' : 'Создать копию конфигурации'}</DialogTitle>
          <DialogDescription>{action?.kind === 'delete'
            ? `Документ «${action.item.name}» можно удалить только если он не назначен ни одному Node. Работающие профили не меняются.`
            : 'Изменение сохраняется только в каталоге. Работающие Node не перезапускаются.'}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); void performAction() }}>
          {action?.kind !== 'delete' && <label className="block space-y-1 text-sm"><span>Название</span>
            <Input autoFocus maxLength={128} value={actionName} disabled={saving} onChange={event => setActionName(event.target.value)} />
          </label>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={() => setAction(null)}>Отмена</Button>
            <Button type="submit" variant={action?.kind === 'delete' ? 'destructive' : 'default'} disabled={saving || (action?.kind !== 'delete' && !actionName.trim())}>
              {saving ? 'Выполняется…' : action?.kind === 'delete' ? 'Удалить документ' : action?.kind === 'rename' ? 'Сохранить название' : 'Создать копию'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </section>
}
