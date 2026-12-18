import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Copy, EllipsisVertical, Pencil, Plus, Server, Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import { savedBlazeCoreEditorUrl } from '@/entities/core-config'
import { ListGenerator, type ListColumn } from '@/shared/ui/list-generator'
import { Pagination, PaginationContent, PaginationItem, PaginationNext, PaginationPrevious } from '@/shared/ui/pagination'
import { blankBlazeCoreBody, suggestBlankBlazeCoreName } from '../model/blank-blazecore-draft'
import { useSavedCatalogPage, type SavedCoreDocument as Saved } from '../model/use-saved-catalog-page'
import { CoreCatalogToolbar } from './core-catalog-toolbar'
import { catalogIdentityColumn } from './core-catalog-columns'
import { SavedRemovalStatus, useSavedRemovalGuard } from './saved-removal-guard'
import { $fetch } from '@/shared/api/http'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { useAdmin } from '@/entities/administrator'
import { useTranslation } from 'react-i18next'
import { hasPermission, type AdminDetails } from '@/entities/administrator'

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
  onNewDraft: () => void
  onAction: (kind: DocumentAction['kind']) => void
}

function canOpenSavedDocument(canEdit: boolean, format: Saved['editor_format']) {
  return canEdit && format === 'json-v1'
}

export function DocumentRowActions({ item, canEdit, canCopy, canDelete, canReadNodes, onOpen, onUsage, onNewDraft, onAction }: DocumentRowProps) {
  const { t } = useTranslation()
  const canOpen = canOpenSavedDocument(canEdit, item.editor_format)
  const canDuplicate = canCopy && item.editor_format === 'json-v1'
  const canStartBlank = canCopy && item.editor_format === 'unsupported'
  return <div className="flex shrink-0 items-center gap-1 self-end sm:self-auto" onClick={event => event.stopPropagation()}>
      {canOpen && <Button type="button" variant="outline" size="sm" onClick={onOpen}>Открыть редактор</Button>}
      {(canEdit || canDuplicate || canStartBlank || canDelete || canReadNodes) && <DropdownMenu>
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
          {canStartBlank && <DropdownMenuItem onSelect={onNewDraft}>
            <Plus className="size-4" />{t('nodes.infrastructure.newBlankDraft', { defaultValue: 'New blank draft' })}
          </DropdownMenuItem>}
          {canDuplicate && <DropdownMenuItem onSelect={() => onAction('copy')}><Copy className="size-4" />Создать копию</DropdownMenuItem>}
          {canDelete && <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => onAction('delete')}><Trash2 className="size-4" />Удалить</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>}
    </div>
}

export function DocumentIdentity({ item, canEdit, onOpen }: Pick<DocumentRowProps, 'item' | 'canEdit' | 'onOpen'>) {
  const { t } = useTranslation()
  const modern = item.editor_format === 'json-v1'
  const canOpen = canOpenSavedDocument(canEdit, item.editor_format)
  return <div className="space-y-1">
    {canOpen ? <button type="button" className="text-start hover:underline focus-visible:underline" onClick={event => { event.stopPropagation(); onOpen() }}>{item.name}</button> : item.name}
    <p className="text-xs font-normal text-muted-foreground">{t(modern ? 'nodes.infrastructure.catalogDocumentV1' : 'nodes.infrastructure.legacyDocumentUnsupported')} · v{item.revision}</p>
    {!canOpen && <details className="text-xs font-normal">
      <summary className="cursor-pointer text-primary">{t('details')}</summary>
      {!modern && <p>{t('nodes.infrastructure.legacyDocumentReadOnly')}</p>}
      <p>{t('coreEditor.section.inbounds')}: {item.native_summary?.listener_count ?? 0}</p>
      {(item.native_summary?.names ?? []).map(name => <span className="me-2" key={name}>{name}</span>)}
    </details>}
  </div>
}

export function savedCatalogPermissions(admin: AdminDetails | null | undefined) {
  const canCreate = hasPermission(admin, 'cores', 'create')
  const canReadNodes = hasPermission(admin, 'nodes', 'read')
  const canRead = hasPermission(admin, 'cores', 'read')
  const canEdit = canRead && hasPermission(admin, 'cores', 'update')
  const canCopy = canCreate && canRead
  const canDelete = hasPermission(admin, 'cores', 'delete')
  const canCapture = canCreate && canReadNodes

  return { canCreate, canRead, canReadNodes, canEdit, canCopy, canDelete, canCapture }
}

function useCatalogNodeChoices(allowed: boolean) {
  const [nodes, setNodes] = useState<NodeChoice[]>([])
  const [nodesFailed, setNodesFailed] = useState(false)
  const [revision, retry] = useState(0)
  useEffect(() => {
    if (!allowed) return
    const controller = new AbortController()
    setNodesFailed(false)
    $fetch<{ nodes: NodeChoice[] }>('/api/node-registry/nodes', { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setNodes(result.nodes.filter(node => node.status === 'approved'))
    }, () => {
      if (controller.signal.aborted) return
      setNodes([])
      setNodesFailed(true)
    })
    return () => controller.abort()
  }, [allowed, revision])
  return { nodes, nodesFailed, retryNodes: () => retry(previous => previous + 1) }
}

async function createSavedDocument({ createMode, name, nodeId }: { createMode: CreateMode; name: string; nodeId: string }) {
  const body = createMode === 'blank' ? blankBlazeCoreBody(name) : { node_uuid: nodeId, name: name.trim() }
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
  const [createMode, setCreateMode] = useState<CreateMode | null>(null)
  const [nodeId, setNodeId] = useState('')
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [action, setAction] = useState<DocumentAction | null>(null)
  const [actionName, setActionName] = useState('')
  return { createMode, setCreateMode, nodeId, setNodeId, name, setName, saving, setSaving,
    action, setAction, actionName, setActionName }
}

type SavedCatalogDrafts = ReturnType<typeof useSavedCatalogDrafts>
type CatalogPermissions = ReturnType<typeof savedCatalogPermissions>
type CatalogDocuments = ReturnType<typeof useSavedCatalogPage> & ReturnType<typeof useCatalogNodeChoices>
type CatalogContext = SavedCatalogDrafts & CatalogPermissions & CatalogDocuments & { navigate: ReturnType<typeof useNavigate> }

async function createDocument(state: CatalogContext) {
  const { canCreate, createMode, name, nodeId, saving, setSaving, setCreateMode, canEdit, navigate, load } = state
  if (!canCreate || !createMode || !name.trim() || saving || (createMode === 'from-node' && !nodeId)) return
  setSaving(true)
  try {
    const created = await createSavedDocument({ createMode, name, nodeId })
    setCreateMode(null)
    toast.success('Конфигурация сохранена в каталоге, без изменения Node.')
    await load()
    if (canOpenSavedDocument(canEdit, created.editor_format)) openSavedConfig(navigate, created.id)
  } catch { toast.error('Не удалось создать документ. Проверьте имя и исходный профиль.') }
  finally { setSaving(false) }
}

function createCommands(state: CatalogContext) {
  const { canCreate, setCreateMode, setNodeId, setName } = state
  function showCreate(mode: CreateMode, suggestedName = '') {
    if (!canCreate) return
    setCreateMode(mode)
    setNodeId('')
    setName(suggestedName)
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
    if (result && canOpenSavedDocument(canEdit, action.item.editor_format)) openSavedConfig(navigate, result.id)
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
  const { canCreate, canCapture, showCreate } = catalog
  return <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">Конфигурации BlazeCore</h2>
          <p className="text-sm text-muted-foreground">Сохранённые документы отдельно от серверов. Редактирование не запускает ядро.</p>
        </div>
        <div className="flex items-center gap-2">
          {canCreate && <Button type="button" size="sm" onClick={() => showCreate('blank')}><Plus className="me-2 size-4" />Создать документ</Button>}
          {canCapture && <DropdownMenu>
            <DropdownMenuTrigger asChild><Button type="button" size="icon" variant="outline" aria-label="Другие способы создания конфигурации"><EllipsisVertical className="size-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => showCreate('from-node')}><Server className="size-4" />Сохранить с сервера</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>}
        </div>
      </div>
}

function savedCatalogColumns(catalog: CatalogView, t: ReturnType<typeof useTranslation>['t']): ListColumn<Saved>[] {
  const { canEdit, canCopy, canDelete, canReadNodes, openConfig, startAction, showCreate } = catalog
  const name = catalogIdentityColumn<Saved>(t, item => <DocumentIdentity item={item} canEdit={canEdit}
    onOpen={() => openConfig(item.id)} />, () => 'BlazeCore')
  if (!canEdit && !canCopy && !canDelete && !canReadNodes) return [name]
  return [name, { id: 'actions', header: '', width: 'auto', align: 'end',
    cell: item => <DocumentRowActions {...{item, canEdit, canCopy, canDelete, canReadNodes}}
      onOpen={() => openConfig(item.id)} onUsage={() => openConfig(item.id, 'assignments')}
      onNewDraft={() => showCreate('blank', suggestBlankBlazeCoreName(item.name))} onAction={kind => startAction(kind, item)} />,
  }]
}

function CatalogPageNavigation({ loading, offset, previous, nextOffset, setOffset }: CatalogDocuments) {
  const { t } = useTranslation()
  if (!offset && nextOffset === null) return null
  return <Pagination aria-label={t('previous') + ' / ' + t('next')}>
    <PaginationContent>
      <PaginationItem><PaginationPrevious aria-label={t('previous')} disabled={!offset || loading} onClick={previous} /></PaginationItem>
      <PaginationItem><PaginationNext aria-label={t('next')} disabled={nextOffset === null || loading}
        onClick={() => { if (nextOffset !== null) setOffset(nextOffset) }} /></PaginationItem>
    </PaginationContent>
  </Pagination>
}

function SavedCatalogDocuments({ catalog }: CatalogContentProps) {
  const { t } = useTranslation()
  const { search, setSearch, error, loading, items, canEdit, openConfig, offset } = catalog
  const emptyLabel = search.trim() || offset ? 'nodes.infrastructure.configurationNoMatches' : 'nodes.infrastructure.configurationEmpty'
  return <>
    <CoreCatalogToolbar query={search} setQuery={setSearch} refresh={() => void catalog.load()} refreshing={loading} />
    {error ? <p role="alert">{t('nodes.infrastructure.configurationLoadError')}</p>
      : <ListGenerator data={items} columns={savedCatalogColumns(catalog, t)} getRowId={item => item.id}
          onRowClick={canEdit ? item => { if (canOpenSavedDocument(canEdit, item.editor_format)) openConfig(item.id) } : undefined}
          className="gap-3" isLoading={loading} emptyState={<p className="p-5 text-muted-foreground">{t(emptyLabel)}</p>} />}
    <CatalogPageNavigation {...catalog} />
  </>
}

function SavedCatalogCreate({ catalog }: CatalogContentProps) {
  const { t } = useTranslation()
  const { createMode, setCreateMode, saving, createDocument, nodeId, setNodeId, nodes, nodesFailed, retryNodes, name, setName } = catalog
  return <Dialog open={createMode !== null} onOpenChange={open => { if (!open && !saving) setCreateMode(null) }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{createMode === 'from-node' ? 'Сохранить профиль сервера' : t('nodes.infrastructure.newBlankDraft', { defaultValue: 'New blank draft' })}</DialogTitle>
          <DialogDescription>{createMode === 'from-node' ? 'Сохраняется копия применённого профиля Node. Сам сервер не изменяется.' : t('nodes.infrastructure.newBlankDraftHint', { defaultValue: 'Creates a separate blank BlazeCore document. The original and its node assignments stay unchanged.' })}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); void createDocument() }}>
          {createMode === 'from-node' && nodesFailed && <p role="alert" className="text-sm text-destructive">
            Не удалось загрузить список узлов. <button type="button" className="underline" onClick={retryNodes}>Повторить</button>
          </p>}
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

function SavedActionHeader({ action }: { action: DocumentAction }) {
  const { t } = useTranslation()
  const labels = { delete: 'delete', rename: 'edit', copy: 'duplicate' }
  return <DialogHeader>
    <DialogTitle>{t(labels[action.kind])}: {action.item.name}</DialogTitle>
    <DialogDescription>BlazeCore · {action.item.id} · v{action.item.revision}</DialogDescription>
  </DialogHeader>
}

function SavedActionFields({ catalog, action, guard }: CatalogContentProps & {
  action: DocumentAction; guard: ReturnType<typeof useSavedRemovalGuard>
}) {
  const { t } = useTranslation()
  const { actionName, setActionName, setAction, saving, performAction } = catalog
  const removing = action.kind === 'delete'
  const allowed = !saving && (removing ? guard.state === 'unassigned' : Boolean(actionName.trim()))
  const label = { delete: 'delete', rename: 'save', copy: 'duplicate' }[action.kind]
  return <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (allowed) void performAction() }}>
    {removing ? <SavedRemovalStatus guard={guard} /> : <label className="block space-y-1 text-sm"><span>{t('name')}</span>
      <Input autoFocus maxLength={128} value={actionName} disabled={saving} onChange={event => setActionName(event.target.value)} />
    </label>}
    <DialogFooter>
      <Button type="button" variant="outline" disabled={saving} onClick={() => setAction(null)}>{t('cancel')}</Button>
      <Button type="submit" variant={removing ? 'destructive' : 'default'} disabled={!allowed}>{t(saving ? 'loading' : label)}</Button>
    </DialogFooter>
  </form>
}

function SavedCatalogAction({ catalog }: CatalogContentProps) {
  const { action, setAction, saving, canReadNodes } = catalog
  const deletion = useSavedRemovalGuard(action?.kind === 'delete' ? action.item : null, canReadNodes)
  if (!action) return null
  return <Dialog open onOpenChange={open => { if (!open && !saving) setAction(null) }}>
    <DialogContent className="max-w-md">
      <SavedActionHeader action={action} />
      <SavedActionFields catalog={catalog} action={action} guard={deletion} />
    </DialogContent>
  </Dialog>
}

/** Saved documents remain separate from node runtime. */
export default function BlazeCoreSavedCatalog() {
  const navigate = useNavigate()
  const { admin } = useAdmin()
  const permissions = savedCatalogPermissions(admin)
  const documents = useSavedCatalogPage(permissions.canRead)
  const choices = useCatalogNodeChoices(permissions.canCapture)
  const drafts = useSavedCatalogDrafts()
  const state = { navigate, ...permissions, ...documents, ...choices, ...drafts }
  const catalog = { ...state, ...createCommands(state), ...catalogDocumentActions(state) }
  return <section className="min-w-0 space-y-4" aria-label="Каталог конфигураций BlazeCore">
    <SavedCatalogToolbar catalog={catalog} />
    <SavedCatalogDocuments catalog={catalog} />
    <SavedCatalogCreate catalog={catalog} />
    <SavedCatalogAction catalog={catalog} />
  </section>
}
