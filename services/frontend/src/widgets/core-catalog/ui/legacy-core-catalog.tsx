import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { configurationTypeLabel } from '@/entities/core-config'
import type { ArchivedCoresResponse } from '@/shared/api/generated'
import { $fetch } from '@/shared/api/http'
import { Button } from '@/shared/ui/button'
import { Alert, AlertDescription } from '@/shared/ui/alert'
import { ListGenerator } from '@/shared/ui/list-generator'
import { catalogIdentityColumn } from './core-catalog-columns'
import { CatalogPageNavigation } from './catalog-page-navigation'

const legacyPageSize = 50

export default function LegacyCoreCatalog() {
  const { t } = useTranslation()
  const [offset, setOffset] = useState(0)
  const { data, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: ['/api/cores/legacy', offset],
    queryFn: () => $fetch<ArchivedCoresResponse>('/api/cores/legacy', { query: { offset, limit: legacyPageSize } }),
  })
  return <section className="grid gap-3">
    <p className="text-sm text-muted-foreground">{t('nodes.infrastructure.legacyCoresDescription', {
      defaultValue: 'These saved types have no WayLane editor. Only metadata is shown.',
    })}</p>
    <p className="text-sm text-muted-foreground">{t('nodes.infrastructure.legacyCleanupUnavailable')}</p>
    <LegacyRows {...{ data, isPending, isError, reload: () => { void refetch() } }} />
    <CatalogPageNavigation canPrevious={offset > 0} canNext={!!data && offset + legacyPageSize < data.total} loading={isFetching}
      previous={() => setOffset(value => Math.max(0, value - legacyPageSize))} next={() => setOffset(value => value + legacyPageSize)} />
  </section>
}

function LegacyRows({ data, isPending, isError, reload }: { data?: ArchivedCoresResponse; isPending: boolean; isError: boolean; reload: () => void }) {
  const { t } = useTranslation()
  if (isPending) return <p role="status">{t('loading', { defaultValue: 'Loading…' })}</p>
  if (isError) return <Alert variant="destructive" className="flex flex-wrap items-center justify-between gap-2">
    <AlertDescription>{t('nodes.infrastructure.legacyCoresLoadFailed', { defaultValue: 'Could not load unsupported configurations.' })}</AlertDescription>
    <Button type="button" variant="outline" onClick={reload}>{t('retry', { defaultValue: 'Retry' })}</Button>
  </Alert>
  if (!data?.cores.length) return <p>{t('nodes.infrastructure.legacyCoresEmpty', { defaultValue: 'No unsupported configurations.' })}</p>
  const identity = catalogIdentityColumn<ArchivedCoresResponse['cores'][number]>(t, item => item.name, item => configurationTypeLabel(item.type))
  return <ListGenerator data={data.cores} columns={[identity]} getRowId={item => item.id} />
}
