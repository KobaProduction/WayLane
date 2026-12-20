import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Archive, Globe, MoreHorizontal, Server } from 'lucide-react'
import { useAdmin } from '@/entities/administrator'
import { configurationCatalogState, useConfigurationOptions, type ConfigurationOption } from '@/entities/core-config'
import { usePersistedViewMode } from '@/shared/lib/use-persisted-view-mode'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { Card } from '@/shared/ui/card'
import { SearchToolbar } from '@/shared/ui/search-toolbar'
import { BulkActionsBar } from '@/shared/ui/bulk-actions-bar'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { ListGenerator, type ListColumn } from '@/shared/ui/list-generator'
import { ListGeneratorGrid } from '@/shared/ui/list-generator-grid'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/shared/ui/tooltip'
import ViewToggle from '@/shared/ui/view-toggle'
import { filterLibrary, libraryPath } from '../model/library-actions'
import { savedCatalogPermissions } from '../model/catalog-permissions'
import { useLibraryUsage, type LibraryUsage } from '../model/use-library-usage'
import { CoreCatalogFeedback } from './core-catalog-feedback'
import CoreActionsMenu from './core-actions-menu'
import { LibraryDialog, type LibraryAction } from '@/features/manage-core-config'
import { ArchiveMenuItem } from './configuration-archive'

function LibraryActions() {
  const { t } = useTranslation()
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button size="icon-md" variant="outline" aria-label={t('vpnLibrary.manage')}><MoreHorizontal /></Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem asChild className="sm:hidden">
        <Link to="?archive=1"><Archive className="size-4" />{t('vpnLibrary.archive')}</Link>
      </DropdownMenuItem>
      {['blazecore', 'xray', 'legacy'].map(engine => <DropdownMenuItem asChild key={engine}>
        <Link to={'?engine=' + engine}>{t('vpnLibrary.' + engine)}</Link>
      </DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>
}

type Actions = {
  permissions: ReturnType<typeof savedCatalogPermissions>
  open: (item: ConfigurationOption) => void
  request: (action: LibraryAction) => void
}

function LibraryMenu({ item, actions }: { item: ConfigurationOption; actions: Actions }) {
  const { canEdit, canCopy, canDelete } = actions.permissions
  const supported = !item.saved || item.saved.editor_format === 'json-v1'
  return <CoreActionsMenu core={item} onEdit={actions.open} canUpdate={canEdit && supported}
    canCreate={canCopy && supported} canDelete={canDelete}
    onDuplicate={() => actions.request({ kind: 'copy', item })}
    onDelete={() => actions.request({ kind: 'delete', items: [item] })}>
    {canEdit && <ArchiveMenuItem item={item} />}
  </CoreActionsMenu>
}

function LibraryName({ item, canEdit }: { item: ConfigurationOption; canEdit: boolean }) {
  const { t } = useTranslation()
  const legacy = item.saved?.editor_format === 'unsupported'
  const content = <>
    <span aria-hidden className={cn('size-2 shrink-0 rounded-full', legacy ? 'bg-muted-foreground' : 'bg-green-500')} />
    <span className="truncate">{item.name}</span>
  </>
  const style = 'flex min-w-0 items-center gap-2 rounded-sm font-medium focus-visible:ring-inset focus-visible:ring-2'
  return <Tooltip>
    <TooltipTrigger asChild>
      {canEdit ? <Link to={libraryPath(item)} onClick={event => event.stopPropagation()} className={style}>{content}</Link>
        : <span className={style} tabIndex={0}>{content}</span>}
    </TooltipTrigger>
    <TooltipContent className="max-w-72 break-words">
      {item.name}{legacy && ' · ' + t('vpnLibrary.legacy')}
    </TooltipContent>
  </Tooltip>
}

function UsageCount({ kind, count }: { kind: keyof LibraryUsage; count?: number }) {
  const { t } = useTranslation()
  const Icon = kind === 'nodes' ? Server : Globe
  const label = t(kind === 'nodes' ? 'nodes.directoryTitle' : 'hosts')
  return <span className={cn('inline-flex items-center gap-1.5 text-sm tabular-nums', !count && 'text-muted-foreground')}>
    <Icon className="size-4 text-muted-foreground" aria-hidden />
    <span className="sr-only">{label} </span>{count ?? '—'}
  </span>
}

function LibraryCard({ item, actions, usage, selected, selectionControl }: {
  item: ConfigurationOption; actions: Actions; usage: LibraryUsage; selected?: boolean; selectionControl?: ReactNode
}) {
  const { canEdit } = actions.permissions
  return <Card className={cn('flex h-full items-center gap-3 px-4 py-5 transition-colors', canEdit && 'cursor-pointer hover:bg-accent',
    selected && 'border-primary/50 bg-accent/30')} onClick={canEdit ? () => actions.open(item) : undefined}>
    {selectionControl}
    <div className="min-w-0 flex-1">
      <LibraryName item={item} canEdit={canEdit} />
      {(usage.nodes || usage.hosts) && <div className="mt-2 flex gap-4">
        {usage.nodes && <UsageCount kind="nodes" count={usage.nodes(item.id)} />}
        {usage.hosts && <UsageCount kind="hosts" count={usage.hosts(item.id)} />}
      </div>}
    </div>
    <LibraryMenu item={item} actions={actions} />
  </Card>
}

function useLibraryColumns(actions: Actions, usage: LibraryUsage) {
  const { t } = useTranslation()
  const { canEdit, canCopy, canDelete } = actions.permissions
  const columns: ListColumn<ConfigurationOption>[] = [
    { id: 'name', header: t('name'), width: 'minmax(0, 2.5fr)', cell: item => <LibraryName item={item} canEdit={canEdit} /> },
  ]
  for (const kind of ['nodes', 'hosts'] as const) {
    const count = usage[kind]
    if (count) columns.push({
      id: kind, header: t(kind === 'nodes' ? 'nodes.directoryTitle' : 'hosts'), align: 'center', headerClassName: 'text-center',
      width: 'minmax(5rem, 0.45fr)', mobileWidth: '3.5rem', cell: item => <UsageCount kind={kind} count={count(item.id)} />,
    })
  }
  if (canEdit || canCopy || canDelete) columns.push({
    id: 'actions', header: '', width: '32px', align: 'end', cell: item => <LibraryMenu item={item} actions={actions} />,
  })
  return columns
}

export function VpnLibrary() {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [mode, setMode] = usePersistedViewMode('view-mode:cores', 'list')
  const [selection, select] = useState<string[]>([])
  const [action, request] = useState<LibraryAction | null>(null)
  const options = useConfigurationOptions()
  const status = configurationCatalogState({ isPending: options.isPending, isError: options.isError, hasData: !!options.data })
  const permissions = savedCatalogPermissions(admin)
  const actions: Actions = { permissions, open: item => navigate(libraryPath(item)), request }
  const counters = useLibraryUsage(permissions)
  const columns = useLibraryColumns(actions, counters.usage)
  const rows = filterLibrary(options.data ?? [], query)
  const selectedIds = new Set(selection)
  const selected = rows.filter(row => selectedIds.has(row.id))
  const refresh = () => { void options.refetch(); counters.refresh() }
  const ready = status === 'ready'
  const list = {
    data: rows, getRowId: (item: ConfigurationOption) => item.id, isLoading: status === 'loading', loadingRows: 6,
    enableSelection: permissions.canDelete && ready, selectedRowIds: selection, showEmptyState: false,
    onSelectionChange: (ids: (number | string)[]) => select(ids.map(String)),
  }
  return <section className="flex min-w-0 flex-col gap-4 px-4 py-4" aria-label={t('serverCore.library')}>
    <SearchToolbar query={query} setQuery={value => { setQuery(value); select([]) }} refresh={refresh} refreshing={options.isFetching || counters.refreshing}>
      <ViewToggle value={mode} onChange={setMode} />
      <Button asChild size="sm" variant="outline" className="ms-auto hidden sm:inline-flex">
        <Link to="?archive=1"><Archive className="size-4" />{t('vpnLibrary.archive')}</Link>
      </Button>
      <LibraryActions />
    </SearchToolbar>
    {ready && permissions.canDelete && selected.length > 0 && <BulkActionsBar selectedCount={selected.length}
      onClear={() => select([])} onDelete={() => request({ kind: 'delete', items: selected })} />}
    <CoreCatalogFeedback status={status} empty={!rows.length} filtered={!!query.trim()} refreshing={options.isFetching}
      retry={refresh} clear={() => setQuery('')} />
    {(list.isLoading || (ready && rows.length > 0)) && (mode === 'list'
      ? <ListGenerator {...list} columns={columns} onRowClick={permissions.canEdit ? actions.open : undefined}
          className="gap-3" headerClassName="border-x border-transparent" />
      : <ListGeneratorGrid {...list} injectSelectionProps className="gap-4"
          renderItem={item => <LibraryCard item={item} actions={actions} usage={counters.usage} />} />)}
    {ready && action && <LibraryDialog action={action} canReadNodes={permissions.canReadNodes}
      close={() => request(null)} complete={failed => {
        select(failed.map(item => item.id))
        request(failed.length ? { kind: 'delete', items: failed } : null)
      }} />}
  </section>
}
