import { useTranslation } from 'react-i18next'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { SubscriptionCard } from '@/entities/subscription'
import {
  CopySubscriptionUuid, SubscriptionActions, SubscriptionBulkActions, SubscriptionCheckbox,
  SubscriptionCreateDialog, SubscriptionDevicesDialog, SubscriptionConfirmationDialog,
  type SubscriptionCatalogModel,
} from '@/features/subscriptions'

export function SubscriptionCatalog({ model }: { model: SubscriptionCatalogModel }) {
  const { t } = useTranslation()
  const { list, offset, pageSize, changePage, bulk, actions } = model
  return (
    <>
      <div className="space-y-3 px-4 pb-6">
        <div className="flex items-center justify-between gap-3">
          <p className="text-muted-foreground text-sm">{list.data ? t('subscriptionRecords', { count: list.data.total }) : t('subscriptionsDescription')}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void list.refetch()} disabled={list.isFetching}>
            <RefreshCw className="mr-2 size-4" />{t('refresh')}
          </Button>
        </div>
        {bulk.canBulk && list.data?.items.length ? <SubscriptionBulkActions bulk={bulk} /> : null}
        {list.isPending ? <p className="text-muted-foreground text-sm">{t('loading')}</p> : null}
        {list.isError ? <p role="alert" className="text-destructive text-sm">{t('subscriptionRequestFailed')}</p> : null}
        {list.data?.items.length === 0 ? <div className="text-muted-foreground rounded-lg border p-6 text-center text-sm">{t('subscriptionEmpty')}</div> : null}
        <div className="grid gap-3 xl:grid-cols-2">
          {list.data?.items.map(item => (
            <SubscriptionCard
              key={item.uuid}
              item={item}
              selection={<SubscriptionCheckbox uuid={item.uuid} bulk={bulk} />}
              copy={<CopySubscriptionUuid uuid={item.uuid} onCopy={actions.copyUuid} />}
              actions={<SubscriptionActions item={item} actions={actions} />}
            />
          ))}
        </div>
        {list.data && list.data.total > pageSize ? (
          <nav className="flex items-center justify-between gap-3" aria-label={t('subscriptions')}>
            <Button type="button" variant="outline" disabled={offset === 0} onClick={() => changePage(Math.max(0, offset - pageSize))}>{t('previous')}</Button>
            <span className="text-muted-foreground text-sm">{Math.min(offset + 1, list.data.total)}–{Math.min(offset + pageSize, list.data.total)} / {list.data.total}</span>
            <Button type="button" variant="outline" disabled={offset + pageSize >= list.data.total} onClick={() => changePage(offset + pageSize)}>{t('next')}</Button>
          </nav>
        ) : null}
      </div>
      <SubscriptionCreateDialog creation={model.creation} />
      <SubscriptionDevicesDialog deviceManager={model.deviceManager} />
      <SubscriptionConfirmationDialog confirmation={model.confirmation} />
    </>
  )
}
