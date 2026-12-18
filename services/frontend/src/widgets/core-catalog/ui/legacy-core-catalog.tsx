import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { configurationTypeLabel } from '@/entities/core-config'
import type { CoresSimpleResponse } from '@/shared/api/generated'
import { $fetch } from '@/shared/api/http'
import { Button } from '@/shared/ui/button'

const legacyPageSize = 50

export default function LegacyCoreCatalog() {
  const { t } = useTranslation()
  const [offset, setOffset] = useState(0)
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ['/api/cores/legacy', offset],
    queryFn: () => $fetch<CoresSimpleResponse>('/api/cores/legacy', { query: { offset, limit: legacyPageSize } }),
  })
  return <section className="grid gap-3">
    <p className="text-sm text-muted-foreground">{t('nodes.infrastructure.legacyCoresDescription', {
      defaultValue: 'These saved types have no WayLane editor. Only metadata is shown.',
    })}</p>
    <p className="text-sm text-muted-foreground">{t('nodes.infrastructure.legacyCleanupUnavailable')}</p>
    <LegacyRows {...{ data, isPending, isError, reload: () => { void refetch() } }} />
    {data && data.total > legacyPageSize && <div className="flex gap-2">
      <Button variant="outline" disabled={offset === 0} onClick={() => setOffset(offset - legacyPageSize)}>{t('previous', { defaultValue: 'Previous' })}</Button>
      <Button variant="outline" disabled={offset + legacyPageSize >= data.total} onClick={() => setOffset(offset + legacyPageSize)}>{t('next', { defaultValue: 'Next' })}</Button>
    </div>}
  </section>
}

function LegacyRows({ data, isPending, isError, reload }: { data?: CoresSimpleResponse; isPending: boolean; isError: boolean; reload: () => void }) {
  const { t } = useTranslation()
  if (isPending) return <p role="status">{t('loading', { defaultValue: 'Loading…' })}</p>
  if (isError) return <div role="alert" className="flex items-center gap-2">
    {t('nodes.infrastructure.legacyCoresLoadFailed', { defaultValue: 'Could not load unsupported configurations.' })}
    <Button variant="outline" onClick={reload}>{t('retry', { defaultValue: 'Retry' })}</Button>
  </div>
  if (!data?.cores.length) return <p>{t('nodes.infrastructure.legacyCoresEmpty', { defaultValue: 'No unsupported configurations.' })}</p>
  return <ul className="divide-y rounded-md border">
    {data.cores.map(item => <li key={item.id} className="flex flex-wrap justify-between gap-1 p-3">
      <span>{item.name}</span>
      <span className="text-sm text-muted-foreground">{configurationTypeLabel(item.type)}</span>
    </li>)}
  </ul>
}
