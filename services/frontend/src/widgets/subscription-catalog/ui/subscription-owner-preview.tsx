import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { listSubscriptions, SUBSCRIPTION_QUERY_KEY, subscriptionStatusKey, type Subscription } from '@/entities/subscription'
import { hasPermission, useAdmin } from '@/entities/administrator'
import { Button } from '@/shared/ui/button'
import { CatalogReadFailure } from '@/shared/ui/catalog-read-failure'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'

const pageSize = 30
const linkClass = 'text-primary rounded-sm text-sm underline-offset-2 hover:underline focus-visible:outline-2'

function useOwnerPreview(ownerId: number) {
  const { admin } = useAdmin()
  const [offset, setOffset] = useState(0)
  const query = new URLSearchParams({ owner_id: String(ownerId), limit: String(pageSize), offset: String(offset) }).toString()
  const list = useQuery({ queryKey: [...SUBSCRIPTION_QUERY_KEY, 'verified-owner-preview', admin?.id ?? null, query],
    queryFn: async ({ signal }) => {
      const page = await listSubscriptions(query, signal)
      // Backends deployed before owner filtering can silently ignore this query parameter.
      return page?.owner_scope_id === ownerId ? page : null
    } })
  return { list, offset, setOffset }
}

function OwnerPreviewContent({ ownerId }: { ownerId: number }) {
  const { t } = useTranslation()
  const { list, offset, setOffset } = useOwnerPreview(ownerId)
  if (list.isError) return <CatalogReadFailure retry={() => void list.refetch()} busy={list.isFetching} />
  if (list.isPending) return <p role="status" className="text-sm text-muted-foreground">{t('loading')}</p>
  if (!list.data) return <p role="status" className="text-sm text-muted-foreground">{t('adminSubscriptionPreview.unavailable')}</p>
  const { items, total } = list.data
  if (!items.length && offset === 0) return <p role="status" className="text-sm text-muted-foreground">{t('adminSubscriptionPreview.empty')}</p>
  return <>
    <OwnerPreviewTable items={items} />
    <OwnerPreviewNavigation offset={offset} total={total} onOffset={setOffset} busy={list.isFetching} />
  </>
}

function OwnerPreviewNavigation({ offset, total, onOffset, busy }: {
  offset: number; total: number; onOffset: (offset: number) => void; busy: boolean
}) {
  const { t } = useTranslation()
  if (!offset && total <= pageSize) return null
  return <nav className="flex items-center justify-between gap-2" aria-label={t('previous') + ' / ' + t('next')}>
    <Button type="button" variant="outline" disabled={!offset || busy}
      onClick={() => onOffset(Math.max(0, offset - pageSize))}>{t('previous')}</Button>
    <Button type="button" variant="outline" disabled={offset + pageSize >= total || busy}
      onClick={() => onOffset(offset + pageSize)}>{t('next')}</Button>
  </nav>
}

function OwnerPreviewTable({ items }: { items: Subscription[] }) {
  const { t } = useTranslation()
  return <Table aria-label={t('adminSubscriptionPreview.title')} className="table-fixed">
    <TableHeader><TableRow>
      <TableHead scope="col" className="w-2/3">{t('subscriptionUuid')}</TableHead>
      <TableHead scope="col">{t('subscriptionOperator.technicalStatus')}</TableHead>
    </TableRow></TableHeader>
    <TableBody>{items.map(item => <TableRow key={item.uuid}>
      <TableCell className="whitespace-normal"><bdi className="break-all font-mono text-xs">{item.uuid}</bdi></TableCell>
      <TableCell className="whitespace-normal">{t(subscriptionStatusKey(item.technical_status))}</TableCell>
    </TableRow>)}</TableBody>
  </Table>
}

export function SubscriptionOwnerPreview({ ownerId }: { ownerId: number | null }) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  return <section className="min-w-0 space-y-4 p-4" aria-labelledby="admin-subs-preview-title">
    <h1 id="admin-subs-preview-title" className="text-lg font-semibold">{t('adminSubscriptionPreview.title')}</h1>
    {ownerId !== null && <p className="text-sm text-muted-foreground">{t('adminSubscriptionPreview.target', { id: ownerId })}</p>}
    <p className="text-sm text-muted-foreground">{t('adminSubscriptionPreview.description')}</p>
    <nav className="flex flex-wrap gap-4" aria-label={t('adminSubscriptionPreview.navigation')}>
      {hasPermission(admin, 'admins', 'read') && <Link className={linkClass} to="/admins">{t('adminSubscriptionPreview.backToAdmins')}</Link>}
      <Link className={linkClass} to="/subscriptions">{t('adminSubscriptionPreview.openCatalog')}</Link>
    </nav>
    {ownerId === null ? <p role="status" className="text-sm text-muted-foreground">{t('adminSubscriptionPreview.unavailable')}</p> :
      <OwnerPreviewContent key={ownerId} ownerId={ownerId} />}
  </section>
}
