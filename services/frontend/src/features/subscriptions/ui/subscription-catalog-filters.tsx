import { subscriptionStatusKey } from '@/entities/subscription'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { catalogSorts, catalogStatuses, type CatalogFilters, type CatalogSort, type CatalogStatus } from '../model/catalog-filters'
import { SubscriptionGroupPicker } from './subscription-group-picker'

type Props = { filters: CatalogFilters; onChange: (changes: Partial<CatalogFilters>) => void; canFilterGroups: boolean }

const selectClass = 'h-9 w-full rounded-md border bg-background px-2 text-sm'

function FindSubscription({ uuid, submit }: { uuid: string; submit: (value: string) => void }) {
  const { t } = useTranslation()
  const [value, setValue] = useState(uuid)
  return <form className="flex min-w-[min(100%,16rem)] flex-1 flex-wrap items-end gap-2" onSubmit={event => {
    event.preventDefault()
    submit(value.trim())
  }}>
    <label className="min-w-36 flex-1 text-sm"><span className="sr-only">{t('subscriptionBrowse.uuid')}</span>
      <Input className="h-9" type="search" dir="ltr" value={value} onChange={event => setValue(event.target.value)} maxLength={36}
        pattern={/^[\da-fA-F][\da-fA-F\-]*$/.source} placeholder={t('subscriptionUuid')} />
    </label>
    <Button type="submit" className="h-9" variant="outline">{t('search')}</Button>
  </form>
}

function OrderAndStatus({ filters, onChange }: Omit<Props, 'canFilterGroups'>) {
  const { t } = useTranslation()
  return <>
    <label className="min-w-36 text-sm">
      <select className={selectClass} aria-label={t("status")} value={filters.status} onChange={event => onChange({ status: event.target.value as CatalogStatus | '' })}>
        <option value="">{t('allStatuses')}</option>
        {catalogStatuses.map(status => <option value={status} key={status}>{t(subscriptionStatusKey(status))}</option>)}
      </select>
    </label>
    <label className="min-w-40 text-sm">
      <select className={selectClass} aria-label={t("subscriptionBrowse.order")} value={filters.sort} onChange={event => onChange({ sort: event.target.value as CatalogSort })}>
        {catalogSorts.map(sort => <option value={sort} key={sort}>{t('subscriptionBrowse.orders.' + sort)}</option>)}
      </select>
    </label>
  </>
}

export function SubscriptionCatalogFilters({ filters, onChange, canFilterGroups }: Props) {
  const { t } = useTranslation()
  const active = filters.uuid || filters.status || filters.groups.length > 0 || filters.sort !== '-created_at'
  return <section className="grid gap-3" aria-label={t('subscriptionBrowse.filters')}>
    <div className="flex flex-wrap items-end gap-3">
      <FindSubscription key={filters.uuid} uuid={filters.uuid} submit={uuid => onChange({ uuid })} />
      <OrderAndStatus {...{ filters, onChange }} />
      {active ? <Button type="button" variant="ghost" onClick={() => onChange({ uuid: '', groups: [], status: '', sort: '-created_at' })}>
        {t('subscriptionBrowse.reset')}
      </Button> : null}
      {canFilterGroups && <SubscriptionGroupPicker catalog selected={filters.groups} onSelect={groups => onChange({ groups })} />}
    </div>
  </section>
}
