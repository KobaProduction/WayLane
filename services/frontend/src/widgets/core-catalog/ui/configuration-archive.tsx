import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Archive, ArchiveRestore, ArrowLeft, RefreshCw } from 'lucide-react'
import { useAdmin } from '@/entities/administrator'
import {
  archivePageSize, CORE_CONFIGURATIONS_PATH, coreConfigurationDocumentUrl, useArchiveEligibility, useArchivePage,
  type ArchivedConfig, type ConfigurationOption,
} from '@/entities/core-config'
import { Button } from '@/shared/ui/button'
import { Card } from '@/shared/ui/card'
import { DropdownMenuItem } from '@/shared/ui/dropdown-menu'
import { ListGenerator, type ListColumn } from '@/shared/ui/list-generator'
import { LoaderButton } from '@/shared/ui/loader-button'
import { savedCatalogPermissions } from '../model/catalog-permissions'
import { useArchiveChange } from '@/features/manage-core-config'
import { CatalogPageNavigation } from './catalog-page-navigation'
import { CoreCatalogFeedback } from './core-catalog-feedback'

export function ArchiveMenuItem({ item }: { item: ConfigurationOption }) {
  const { t } = useTranslation()
  const eligibility = useArchiveEligibility(item)
  const change = useArchiveChange(true)
  const blocked = eligibility.isSuccess && !eligibility.data.allowed
  return <DropdownMenuItem disabled={!eligibility.data?.allowed || eligibility.isFetching || change.isPending}
    onSelect={() => change.mutate(item)}>
    <Archive className="me-2 size-4" />
    <div className="flex flex-col">
      {t('vpnLibrary.moveToArchive')}
      {blocked && <span className="text-xs">{t('vpnLibrary.hasUsers')}</span>}
      {eligibility.isError && <span className="text-xs">{t('vpnLibrary.checkFailed')}</span>}
    </div>
  </DropdownMenuItem>
}

function useArchiveColumns() {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const restore = useArchiveChange(false)
  const columns: ListColumn<ArchivedConfig>[] = [{
    id: 'name', header: t('name'), cell: item => <div className="min-w-0">
      <Link to={coreConfigurationDocumentUrl(item.id, item.engine)} className="break-all font-medium hover:underline">{item.name}</Link>
      <div className="text-xs text-muted-foreground">{item.engine === 'xray' ? 'Xray' : 'BlazeCore'}</div>
    </div>,
  }]
  if (savedCatalogPermissions(admin).canEdit) columns.push({
    id: 'restore', header: '', width: 'max-content', align: 'end',
    cell: item => <LoaderButton size="sm" variant="outline" onClick={() => restore.mutate(item)}
      isLoading={restore.isPending && restore.variables.id === item.id} disabled={restore.isPending}>
      <ArchiveRestore className="size-4" />{t('vpnLibrary.restore')}
    </LoaderButton>,
  })
  return columns
}

export function ConfigurationArchive() {
  const { t } = useTranslation()
  const [offset, setOffset] = useState(0)
  const page = useArchivePage(offset)
  const columns = useArchiveColumns()
  const previous = () => setOffset(Math.max(0, offset - archivePageSize))
  const rows = page.data?.items ?? []
  const next = page.data?.next_offset
  const refresh = () => void page.refetch()
  useEffect(() => {
    if (offset > 0 && page.isSuccess && !rows.length) setOffset(Math.max(0, offset - archivePageSize))
  }, [offset, page.isSuccess, rows.length])
  return <section className="flex min-w-0 flex-col gap-4 p-4" aria-label={t('vpnLibrary.archive')}>
    <div className="flex items-center gap-2">
      <Button variant="outline" size="sm" asChild><Link to={CORE_CONFIGURATIONS_PATH}>
        <ArrowLeft className="size-4 rtl:rotate-180" />{t('coreConfigurations.title')}
      </Link></Button>
      <Button variant="outline" size="icon-md" aria-label={t('autoRefresh.refreshNow')} disabled={page.isFetching} onClick={refresh}>
        <RefreshCw className={page.isFetching ? 'animate-spin' : undefined} />
      </Button>
    </div>
    {page.isError && <CoreCatalogFeedback status="error" empty={false} filtered={false}
      refreshing={page.isFetching} retry={refresh} clear={() => setOffset(0)} />}
    {(page.isPending || (page.isSuccess && rows.length > 0)) && <ListGenerator data={rows} columns={columns} getRowId={item => item.id}
      isLoading={page.isPending} className="gap-3" showEmptyState={false} />}
    {page.isSuccess && !rows.length && !offset && <Card role="status" className="p-6 text-center text-sm text-muted-foreground">
      {t('vpnLibrary.archiveEmpty')}
    </Card>}
    <CatalogPageNavigation canPrevious={offset > 0} canNext={next != null} loading={page.isFetching}
      previous={previous} next={() => { if (next != null) setOffset(next) }} />
  </section>
}
