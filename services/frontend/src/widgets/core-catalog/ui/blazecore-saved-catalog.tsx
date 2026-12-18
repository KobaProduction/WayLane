import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Copy, EllipsisVertical, Pencil, Plus, RefreshCw, Search, Server, Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import { filterSavedDocuments, savedBlazeCoreEditorUrl } from '@/entities/core-config'
import { $fetch } from '@/shared/api/http'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { useAdmin } from '@/entities/administrator'
import { useTranslation } from 'react-i18next'
import { hasPermission } from '@/entities/administrator'

type Saved = {
  id: string
  name: string
  revision: number
  native_summary: { listener_count?: number; names?: string[] }
  updated_at: string
  editor_format?: 'json-v1' | 'unsupported'
}
type NodeChoice = { node_uuid: string; display_name: string; status: string }
type CreateMode = 'blank' | 'from-node'
type DocumentAction = { kind: 'copy' | 'rename' | 'delete'; item: Saved }
const library = '/api/core-configurations/blazecore'

type DocumentRowProps = {
  item: Saved
  canEdit: boolean
  canCopy: boolean
  canDelete: boolean
  canReadNodes: boolean
  onOpen: () => void
  onUsage: () => void
  onAction: (kind: DocumentAction['kind']) => void
}

function DocumentRowActions({ item, canEdit, canCopy, canDelete, canReadNodes, onOpen, onUsage, onAction }: DocumentRowProps) {
  const canOpen = canEdit && item.editor_format === 'json-v1'
  return <div className="flex shrink-0 items-center gap-1 self-end sm:self-auto">
      {canOpen && <Button type="button" variant="outline" size="sm" onClick={onOpen}>Открыть редактор</Button>}
      {(canEdit || canCopy || canDelete || canReadNodes) && <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon" aria-label={`Действия с конфигурацией ${item.name}`}>
            <EllipsisVertical className="size-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {canReadNodes && canOpen && <DropdownMenuItem onSelect={onUsage}><Users className="size-4" />Где используется</DropdownMenuItem>}
          {canReadNodes && <DropdownMenuItem asChild><Link to="/nodes"><Server className="size-4" />Перейти к серверам</Link></DropdownMenuItem>}
          {(canReadNodes && (canEdit || canCopy || canDelete)) && <DropdownMenuSeparator />}
          {canEdit && <DropdownMenuItem onSelect={() => onAction('rename')}><Pencil className="size-4" />Переименовать</DropdownMenuItem>}
          {canCopy && <DropdownMenuItem onSelect={() => onAction('copy')}><Copy className="size-4" />Создать копию</DropdownMenuItem>}
          {canDelete && <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => onAction('delete')}><Trash2 className="size-4" />Удалить</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>}
    </div>
}

function DocumentRow({ item, canEdit, canCopy, canDelete, canReadNodes, onOpen, onUsage, onAction }: DocumentRowProps) {
  const { t } = useTranslation()
  const modern = item.editor_format === 'json-v1'
  const canOpen = canEdit && modern
  return <div className="flex min-w-0 flex-col gap-3 border-b px-3 py-3 last:border-b-0 hover:bg-muted/20 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
    <div className="min-w-0 flex-1">
      {canOpen ? <button type="button" className="max-w-full text-start font-medium text-foreground hover:text-primary hover:underline underline-offset-2 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" onClick={onOpen}>
        <span className="break-words">{item.name}</span>
      </button> : <span className="break-words font-medium">{item.name}</span>}
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>BlazeCore</span>
        <span>{modern ? t('nodes.infrastructure.catalogDocumentV1') : t('nodes.infrastructure.legacyDocumentUnsupported')}</span>
        <span className="tabular-nums">Ревизия v{item.revision}</span>
        <span className="tabular-nums">Inbound: {item.native_summary?.listener_count ?? 0}</span>
      </div>
      {!canOpen && <details className="mt-2 text-sm">
        <summary className="w-fit cursor-pointer rounded-sm text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Просмотреть сведения</summary>
        <div className="mt-2 space-y-2 rounded-md border p-3 text-muted-foreground">
          <p>Доступны только метаданные. Для защищённых нативных полей требуется право на редактирование Core.</p>
          {!modern && <p>{t('nodes.infrastructure.legacyDocumentReadOnly')}</p>}
          {(item.native_summary?.names ?? []).length > 0
            ? <ul className="list-inside list-disc break-all">{item.native_summary.names?.map(name => <li key={name}>{name}</li>)}</ul>
            : <p>Именованных listener’ов нет.</p>}
        </div>
      </details>}
    </div>
    <DocumentRowActions item={item} canEdit={canEdit} canCopy={canCopy} canDelete={canDelete} canReadNodes={canReadNodes}
      onOpen={onOpen} onUsage={onUsage} onAction={onAction} />
  </div>
}


function useSavedCatalogPermissions() {
  const { admin } = useAdmin()
  const canCreate = hasPermission(admin, 'cores', 'create')
  const canReadNodes = hasPermission(admin, 'nodes', 'read')
  const canRead = hasPermission(admin, 'cores', 'read')
  const canEdit = canRead && hasPermission(admin, 'cores', 'update')
  const canCopy = canCreate && canRead
  const canDelete = hasPermission(admin, 'cores', 'delete')
  const canCapture = canCreate && canReadNodes

  return { canCreate, canReadNodes, canEdit, canCopy, canDelete, canCapture }
}

function readSavedCatalog(canCapture: boolean) {
  return Promise.all([
    $fetch<{ items: Saved[] }>(library, { query: { include_editor_format: true } }),
    canCapture ? $fetch<{ nodes: NodeChoice[] }>('/api/node-registry/nodes') : Promise.resolve({ nodes: [] }),
  ])
}

function useCatalogDocuments(canCapture: boolean) {
  const [items, setItems] = useState<Saved[]>([])
  const [nodes, setNodes] = useState<NodeChoice[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const load = useCallback(async () => {
    setLoading(true)
    setError(false)
    try {
      const [configs, available] = await readSavedCatalog(canCapture)
      setItems(configs.items)
      setNodes(available.nodes.filter(node => node.status === 'approved'))
    } catch { setError(true) }
    finally { setLoading(false) }
  }, [canCapture])
  useEffect(() => { void load() }, [load])


  return { items, nodes, loading, error, load }
}

async function createSavedDocument({ createMode, name, nodeId }: { createMode: CreateMode; name: string; nodeId: string }) {
  const body = createMode === 'blank' ? { name: name.trim(), editor_format: 'json-v1' } : { node_uuid: nodeId, name: name.trim() }
  return $fetch<{ id: string; editor_format?: 'json-v1' }>(createMode === 'blank' ? library : `${library}/from-node`, { method: 'POST', body })
}

function documentActionRequest({ item, kind }: DocumentAction, actionName: string) {
  const documentUrl = `${library}/${item.id}`
  const body = { expected_revision: item.revision, name: actionName.trim() }
  if (kind === 'copy') return $fetch<{ id: string }>(documentUrl + '/copy', { method: 'POST', body })
  if (kind === 'rename') return $fetch(documentUrl, { method: 'PATCH', body }).then(() => null)
  return $fetch(`${documentUrl}?expected_revision=${item.revision}`, { method: 'DELETE' }).then(() => null)
}

function openSavedConfig(navigate: ReturnType<typeof useNavigate>, id: string, tab?: 'assignments') {
  navigate(savedBlazeCoreEditorUrl(id, tab))
}

function useSavedCatalogDrafts() {
  const [search, setSearch] = useState('')
  const [createMode, setCreateMode] = useState<CreateMode | null>(null)
  const [nodeId, setNodeId] = useState('')
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [action, setAction] = useState<DocumentAction | null>(null)
  const [actionName, setActionName] = useState('')
  return { search, setSearch, createMode, setCreateMode, nodeId, setNodeId, name, setName, saving, setSaving,
    action, setAction, actionName, setActionName }
}

type SavedCatalogDrafts = ReturnType<typeof useSavedCatalogDrafts>
type CatalogPermissions = ReturnType<typeof useSavedCatalogPermissions>
type CatalogDocuments = ReturnType<typeof useCatalogDocuments>
type CatalogContext = SavedCatalogDrafts & CatalogPermissions & CatalogDocuments & { navigate: ReturnType<typeof useNavigate> }

async function createDocument(state: CatalogContext) {
  const { createMode, name, nodeId, saving, setSaving, setCreateMode, canEdit, navigate, load } = state
  if (!createMode || !name.trim() || saving || (createMode === 'from-node' && !nodeId)) return
  setSaving(true)
  try {
    const created = await createSavedDocument({ createMode, name, nodeId })
    setCreateMode(null)
    toast.success('Конфигурация сохранена в каталоге, без изменения Node.')
    await load()
    if (canEdit && created.editor_format === 'json-v1') openSavedConfig(navigate, created.id)
  } catch { toast.error('Не удалось создать документ. Проверьте имя и исходный профиль.') }
  finally { setSaving(false) }
}

function createCommands(state: CatalogContext) {
  const { setCreateMode, setNodeId, setName } = state
  function showCreate(mode: CreateMode) {
    setCreateMode(mode)
    setNodeId('')
    setName('')
  }

  return { showCreate, createDocument: () => createDocument(state) }
}

function actionError(kind: DocumentAction['kind']) {
  return kind === 'delete'
    ? 'Нельзя удалить назначенный или изменённый документ. Проверьте использование и ревизию.'
    : 'Не удалось сохранить: проверьте имя и ревизию документа.'
}

async function performDocumentAction(state: CatalogContext) {
  const { action, saving, actionName, setSaving, load, canEdit, navigate, setAction } = state
  if (!action || saving) return
  const { kind } = action
  if (kind !== 'delete' && !actionName.trim()) return
  setSaving(true)
  try {
    const result = await documentActionRequest(action, actionName)
    await load()
    if (result && canEdit && action.item.editor_format === 'json-v1') openSavedConfig(navigate, result.id)
    toast.success(kind === 'delete' ? 'Неиспользуемый документ удалён.' : 'Изменения сохранены в каталоге. Node не изменён.')
    setAction(null)
  } catch { toast.error(actionError(kind)) }
  finally { setSaving(false) }
}

function catalogDocumentActions(state: CatalogContext) {
  const { setAction, setActionName } = state
  function startAction(kind: DocumentAction['kind'], item: Saved) {
    setAction({ kind, item })
    setActionName(kind === 'copy' ? `${item.name} — копия` : kind === 'rename' ? item.name : '')
  }

  return { startAction, performAction: () => performDocumentAction(state), openConfig: (id: string, tab?: 'assignments') => openSavedConfig(state.navigate, id, tab) }
}

type CatalogView = CatalogContext & ReturnType<typeof createCommands> & ReturnType<typeof catalogDocumentActions>
type CatalogContentProps = { catalog: CatalogView }

function SavedCatalogToolbar({ catalog }: CatalogContentProps) {
  const { loading, load, canCreate, canCapture, showCreate } = catalog
  return <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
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
}

function SavedCatalogDocuments({ catalog }: CatalogContentProps) {
  const { search, setSearch, error, loading, items, canEdit, canCopy, canDelete, canReadNodes, openConfig, startAction } = catalog
  const visible = useMemo(() => filterSavedDocuments(items, search), [items, search])
  return <>
      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input aria-label="Поиск по названию конфигурации или listener" className="ps-9" value={search} onChange={event => setSearch(event.target.value)} placeholder="Поиск конфигурации или listener…" />
      </div>
      {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">Не удалось загрузить каталог. Нажмите «Обновить каталог».</p>}
      {loading && <p role="status" className="text-sm text-muted-foreground">Загрузка конфигураций…</p>}
      {!loading && !error && <div className="overflow-hidden rounded-md border">
        {visible.length ? visible.map(item => <DocumentRow key={item.id} item={item} canEdit={canEdit}
          canCopy={canCopy} canDelete={canDelete} canReadNodes={canReadNodes} onOpen={() => openConfig(item.id)}
          onUsage={() => openConfig(item.id, 'assignments')} onAction={kind => startAction(kind, item)} />)
          : <p className="p-5 text-sm text-muted-foreground">{items.length ? 'По запросу конфигурации не найдены.' : 'Сохранённых конфигураций пока нет. Создайте документ или сохраните профиль сервера.'}</p>}
      </div>}
  </>
}

function SavedCatalogCreate({ catalog }: CatalogContentProps) {
  const { createMode, setCreateMode, saving, createDocument, nodeId, setNodeId, nodes, name, setName } = catalog
  return <Dialog open={createMode !== null} onOpenChange={open => { if (!open && !saving) setCreateMode(null) }}>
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
}

function SavedCatalogAction({ catalog }: CatalogContentProps) {
  const { action, setAction, saving, performAction, actionName, setActionName } = catalog
  return <Dialog open={action !== null} onOpenChange={open => { if (!open && !saving) setAction(null) }}>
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
}

/** Saved documents remain separate from node runtime. */
export default function BlazeCoreSavedCatalog() {
  const navigate = useNavigate()
  const permissions = useSavedCatalogPermissions()
  const documents = useCatalogDocuments(permissions.canCapture)
  const drafts = useSavedCatalogDrafts()
  const state = { navigate, ...permissions, ...documents, ...drafts }
  const catalog = { ...state, ...createCommands(state), ...catalogDocumentActions(state) }
  return <section className="min-w-0 space-y-4" aria-label="Каталог конфигураций BlazeCore">
    <SavedCatalogToolbar catalog={catalog} />
    <SavedCatalogDocuments catalog={catalog} />
    <SavedCatalogCreate catalog={catalog} />
    <SavedCatalogAction catalog={catalog} />
  </section>
}
