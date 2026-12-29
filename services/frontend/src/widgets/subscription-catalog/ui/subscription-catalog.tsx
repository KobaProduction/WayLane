import { type Subscription, SubscriptionStatusBadge } from '@/entities/subscription'
import { AdminFilterCombobox, canPreviewAdminSubscriptions, useAdmin } from '@/entities/administrator'
import { readSubscriptionOwnerId } from '@/shared/lib/subscription-owner-location'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation, useSearchParams } from 'react-router'
import { ChevronRight, Plus, RefreshCw } from 'lucide-react'
import {
  pageSelectionState, safeSubscriptionDetail, SubscriptionActivity, SubscriptionCatalogFilters, SubscriptionDetails, SubscriptionDeviceUsage, SubscriptionGroupPicker, SubscriptionTrafficUsage, submitProductSubscription, updateVisibleSelection, useProductSubscriptions, type PendingSubscriptionAction, type ProductSubscriptionsModel, type SubscriptionBatchAction,
} from '@/features/subscriptions'
import PageHeader from '@/shared/ui/page-header'
import { Button } from '@/shared/ui/button'
import { BoundedPageNavigation } from '@/shared/ui/bounded-page-navigation'
import { Input } from '@/shared/ui/input'
import { Textarea } from '@/shared/ui/textarea'
import { Separator } from '@/shared/ui/separator'
import { Checkbox } from '@/shared/ui/checkbox'
import { CompactIdentifier } from '@/shared/ui/compact-identifier'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import ViewToggle, { type ViewMode } from '@/shared/ui/view-toggle'
import { usePersistedViewMode } from '@/shared/lib/use-persisted-view-mode'

import { openFromRow, useCatalogDialogFocus, useSubscriptionDetailNavigation } from '../model/use-subscription-detail-navigation'
import { subscriptionDetailSearch } from '../model/subscription-detail-location'
import { SubscriptionDetailPanels } from './subscription-detail-actions'

type ModelProps = { model: ProductSubscriptionsModel }
type Text = ProductSubscriptionsModel['t']
type OpenItem = { remember: (trigger: HTMLElement) => void }
type ItemProps = ModelProps & OpenItem & { item: Subscription }
function CatalogBulkActions({ model, viewMode }: ModelProps & { viewMode: ViewMode }) {
  const { t, rights, page, batchPending, askBatch } = model
  const { canBulk, canUpdate, canResetUsage, canReissue, canDelete } = rights
  const { list, selectedHasCoreManaged, selectedUuids } = page
  const data = list.data
  if (!canBulk || !data?.items.length) return null
  if (viewMode === 'list' && selectedUuids.length === 0) return null
  return (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground text-sm">{t('subscriptionOperator.selected', { count: selectedUuids.length })}</span>
            {viewMode === 'grid' && <CatalogPageSelection model={model} />}
            {!!selectedUuids.length && <>
            {canUpdate && !selectedHasCoreManaged ? <>
              <Button type="button" variant="outline" size="sm" disabled={batchPending} onClick={() => askBatch('disable')}>{t('subscriptionOperator.actions.disable')}</Button>
              <Button type="button" variant="outline" size="sm" disabled={batchPending} onClick={() => askBatch('enable')}>{t('subscriptionOperator.actions.enable')}</Button>
            </> : null}
            {canResetUsage && !selectedHasCoreManaged ? <Button type="button" variant="outline" size="sm" disabled={batchPending} onClick={() => askBatch('reset_usage')}>{t('subscriptionOperator.actions.resetUsage')}</Button> : null}
            {canReissue ? <Button type="button" variant="outline" size="sm" disabled={batchPending} onClick={() => askBatch('reissue')}>{t('subscriptionOperator.actions.reissue')}</Button> : null}
            {selectedHasCoreManaged ? <span className="text-muted-foreground text-xs">{t('subscriptionOperator.managedSelection')}</span> : null}
            {canDelete ? <Button type="button" variant="destructive" size="sm" disabled={batchPending} onClick={() => askBatch('delete')}>{t('subscriptionOperator.actions.delete')}</Button> : null}
            </>}
          </div>
  )
}

function CatalogPageSelection({ model: { t, page, batchPending } }: ModelProps) {
  const visible = page.list.data?.items.map(item => item.uuid) ?? []
  return <Checkbox aria-label={t('subscriptionOperator.selectPage')} disabled={batchPending || !visible.length}
    checked={pageSelectionState(page.selectedUuids, visible)} onCheckedChange={checked => {
      page.setSelectedUuids(updateVisibleSelection(page.selectedUuids, visible, checked === true))
    }} />
}

function CatalogItemCheck({ model: { t, page, batchPending }, item }: Pick<ItemProps, 'model' | 'item'>) {
  return <Checkbox checked={page.selectedUuids.includes(item.uuid)} disabled={batchPending}
    onCheckedChange={checked => page.toggleSelection(item.uuid, checked === true)} aria-label={`${t('subscriptions')} ${item.uuid}`} />
}

function CatalogItemIdentity({ model: { t }, item, remember }: ItemProps) {
  const { search } = useLocation()
  return <CompactIdentifier value={item.uuid}>{label => (
    <Link to={{ search: subscriptionDetailSearch(search, item.uuid) }} preventScrollReset
      state={{ subscriptionDetailFromList: true }} data-subscription-link={item.uuid}
      onClick={event => remember(event.currentTarget)} aria-haspopup="dialog"
      aria-label={t('subscriptionOperator.openDetails') + ': ' + item.uuid}
      className="inline-flex items-center rounded-sm text-sm font-medium hover:text-primary underline-offset-2 hover:underline focus-visible:outline-2">
      {label}
    </Link>
  )}</CompactIdentifier>
}

function CatalogNote({ note }: { note: Subscription['note'] }) {
  if (!note) return <span className="text-muted-foreground">—</span>
  return <bdi className="line-clamp-2 whitespace-pre-wrap [overflow-wrap:anywhere]" title={note}>{note}</bdi>
}

function OwnerLink({ item }: { item: Subscription }) {
  if (!item.owner) return <span className="text-muted-foreground">—</span>
  const query = new URLSearchParams({ username: item.owner.username, admin: String(item.owner.id) })
  return <Link className="text-primary block truncate text-sm underline-offset-2 hover:underline" to={'/admins?' + query}>
    <bdi>{item.owner.username}</bdi>
  </Link>
}

function SubscriptionCard(props: ItemProps) {
  const { model: { t, rights }, item } = props
  return <article className="bg-card hover:border-primary/40 cursor-pointer space-y-3 rounded-lg border p-4 shadow-xs" onClick={openFromRow}>
    <div className="flex flex-wrap items-center gap-2">
      {rights.canBulk && <CatalogItemCheck {...props} />}
      <CatalogueIdentity {...props} />
      <SubscriptionStatusBadge item={item} />
    </div>
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
      {item.note && <div className="col-span-full min-w-0">
        <dt className="text-muted-foreground text-xs">{t('subscriptionOperator.noteColumn')}</dt>
        <dd><CatalogNote note={item.note} /></dd>
      </div>}
      {rights.showOwner && <div className="min-w-0"><dt className="text-muted-foreground text-xs">{t('subscriptionActions.owner')}</dt><dd><OwnerLink item={item} /></dd></div>}
      <div className="col-span-full"><dt className="sr-only">{t('subscriptionOperator.activity')}</dt>
        <dd><SubscriptionActivity item={item} /></dd></div>
      {item.expire_at && <div><dt className="text-muted-foreground text-xs">{t('subscriptionExpiry')}</dt><dd>{new Date(item.expire_at).toLocaleDateString()}</dd></div>}
      <div><dt className="text-muted-foreground text-xs">{t('subscriptionManageDevices')}</dt><dd><SubscriptionDeviceUsage item={item} /></dd></div>
      <div><dt className="text-muted-foreground text-xs">{t('subscriptionBrowse.traffic')}</dt><dd><SubscriptionTrafficUsage item={item} /></dd></div>
    </dl>
  </article>
}

function CatalogueIdentity(props: ItemProps) {
  return <div className="min-w-0 flex-1"><CatalogItemIdentity {...props} /></div>
}

function SubscriptionTableRow(props: ItemProps) {
  const { model: { rights }, item } = props
  return <TableRow onClick={openFromRow} className="cursor-pointer">
    {rights.canBulk && <TableCell data-selection-cell><CatalogItemCheck {...props} /></TableCell>}
    <TableCell><CatalogItemIdentity {...props} />
      {rights.showOwner && <div className="mt-1 @min-[47rem]:hidden"><OwnerLink item={item} /></div>}
    </TableCell>
    <TableCell><CatalogNote note={item.note} /></TableCell>
    {rights.showOwner && <TableCell className="hidden @min-[47rem]:table-cell"><OwnerLink item={item} /></TableCell>}
    <TableCell><div className="flex flex-col items-start gap-1">
      <SubscriptionStatusBadge item={item} />
      {item.expire_at && <span className="text-muted-foreground text-xs">{new Date(item.expire_at).toLocaleDateString()}</span>}
    </div></TableCell>
    <TableCell className="text-center whitespace-normal"><SubscriptionActivity item={item} compact /></TableCell>
    <TableCell className="hidden text-center tabular-nums @2xl:table-cell"><SubscriptionDeviceUsage item={item} /></TableCell>
    <TableCell className="text-center whitespace-normal"><SubscriptionTrafficUsage item={item} /></TableCell>
    <TableCell className="hidden @5xl:table-cell"><ChevronRight className="text-muted-foreground size-4 rtl:rotate-180" aria-hidden="true" /></TableCell>
  </TableRow>
}

function catalogColumns(showOwner: boolean) {
  return [
    { label: 'subscriptionOperator.uuidColumn', css: 'w-23 @min-[34rem]:w-26 @5xl:w-28' },
    { label: 'subscriptionOperator.noteColumn', css: 'whitespace-normal' },
    ...(showOwner ? [{ label: 'subscriptionActions.owner', css: 'hidden w-30 @min-[47rem]:table-cell @5xl:w-[16%]' }] : []),
    { label: 'status', css: 'w-22 whitespace-normal @min-[34rem]:w-23 @5xl:w-[13%]' },
    { label: 'subscriptionOperator.activity', css: 'w-21 whitespace-normal text-center @min-[34rem]:w-27 @5xl:w-[14%]' },
    { label: 'subscriptionManageDevices', css: 'hidden w-24 whitespace-normal text-center @2xl:table-cell @5xl:w-27' },
    { label: 'subscriptionBrowse.traffic', css: 'w-19 text-center whitespace-normal @min-[34rem]:w-27 @5xl:w-[16%]' },
  ]
}

function SubscriptionTable({ model, remember }: ModelProps & OpenItem) {
  const { t, rights, page } = model
  return <div className="overflow-hidden rounded-lg border">
    <Table containerClassName="@container" className="table-fixed min-w-[28.5rem] [overflow-wrap:anywhere] @max-[34rem]:[&_th]:text-[13px] @max-5xl:[&_td]:px-1 @max-5xl:[&_th]:px-1" aria-label={t('subscriptions')}>
      <TableHeader><TableRow>
        {rights.canBulk && <TableHead scope="col" className="w-7 @min-[34rem]:w-8 @5xl:w-10"><CatalogPageSelection model={model} /></TableHead>}
        {catalogColumns(rights.showOwner).map(({ label, css }) => <TableHead scope="col" key={label} className={css}>{t(label)}</TableHead>)}
        <TableHead className="hidden w-9 @5xl:table-cell" aria-label={t('subscriptionOperator.openDetails')} />
      </TableRow></TableHeader>
      <TableBody>{page.list.data?.items.map(item => <SubscriptionTableRow key={item.uuid} {...{ item, model, remember }} />)}</TableBody>
    </Table>
  </div>
}

function CatalogOwnerFilter({ model: { page, rights, t } }: ModelProps) {
  const { ownerId, selectOwner, list } = page
  const label = ownerId === null ? 'all' : list.data?.owner_scope_name ?? '#' + ownerId
  if (rights.canFilterOwners) return <AdminFilterCombobox className="w-64 max-w-full" value={label}
    onAdminSelect={admin => selectOwner(admin?.id ?? null)} />
  if (ownerId === null) return null
  return <Button type="button" size="sm" variant="outline" onClick={() => selectOwner(null)}>
    {label} · {t('subscriptionBrowse.reset')}
  </Button>
}

function CatalogRows({ model, remember }: ModelProps & OpenItem) {
  const { t, page: { list } } = model
  const [mode, choose] = usePersistedViewMode('view-mode:subscriptions', 'list')
  return (
    <div className="space-y-3 px-4 pb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <CatalogOwnerFilter model={model} />
          <p className="text-muted-foreground text-sm">{list.data && t('subscriptionRecords', { count: list.data.total })}</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <ViewToggle value={mode} onChange={choose} />
          <Button type="button" variant="outline" size="sm" onClick={() => void list.refetch()} disabled={list.isFetching}>
            <RefreshCw aria-hidden="true" className="size-4" />{t('subscriptionOperator.refresh')}
          </Button>
        </div>
      </div>
      <SubscriptionCatalogFilters filters={model.page.filters} onChange={model.page.filter} canFilterGroups={model.rights.canFilterGroups} />
      <CatalogBulkActions model={model} viewMode={mode} />
      {list.isPending ? <p className="text-muted-foreground text-sm">{t('loading')}</p> : null}
      {list.isError ? <p role="alert" className="text-destructive text-sm">{t('subscriptionRequestFailed')}</p> : null}
      {list.data?.items.length === 0 ? <div className="text-muted-foreground rounded-lg border p-6 text-center text-sm">{t('subscriptionEmpty')}</div> : null}
      {!!list.data?.items.length && (mode === 'list' ? <SubscriptionTable {...{ model, remember }} /> :
        <div className="grid gap-3 xl:grid-cols-2">
          {list.data.items.map(item => <SubscriptionCard key={item.uuid} {...{ model, item, remember }} />)}
        </div>)}
      <BoundedPageNavigation limit={model.page.pageSize} offset={model.page.offset} total={list.data?.total ?? 0}
        onOffset={model.page.changePage} busy={list.isFetching} />
    </div>
  )
}

function CreateSubscriptionDialog({ model }: ModelProps) {
  const { t, creating: form } = model
  const { creating, setCreating, create, groupIds, setGroupIds, deviceLimit, setDeviceLimit, expiresAt, setExpiresAt } = form
  const detail = safeSubscriptionDetail(create.error)
  return (
      <Dialog open={creating} onOpenChange={open => { if (!create.isPending) setCreating(open) }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader><DialogTitle>{t('createSubscription')}</DialogTitle><DialogDescription>{t('subscriptionCreateDescription')}</DialogDescription></DialogHeader>
          <form className="space-y-4" onSubmit={event => submitProductSubscription(event, form)}>
            <label className="block space-y-1 text-sm">{t('subscriptionOperator.note')}
              <Textarea name="note" dir="auto" rows={2} maxLength={500} disabled={create.isPending} />
            </label>
            <SubscriptionGroupPicker selected={groupIds} onSelect={setGroupIds} />
            {create.isError && <p role="alert" className="text-destructive text-sm">
              {t('subscriptionOperator.createFailed')}{detail ? ': ' + detail : '.'}
            </p>}
            <label className="block space-y-1 text-sm"><span>{t('subscriptionDevices')}</span><Input inputMode="numeric" type="number" min={1} value={deviceLimit} onChange={event => setDeviceLimit(event.target.value)} placeholder={t('accessEditor.inherited')} /></label>
            <label className="block space-y-1 text-sm"><span>{t('subscriptionExpiry')}</span><Input type="datetime-local" value={expiresAt} onChange={event => setExpiresAt(event.target.value)} /></label>
            <DialogFooter><Button type="button" variant="outline" disabled={create.isPending} onClick={() => setCreating(false)}>{t('cancel')}</Button><Button type="submit" disabled={create.isPending}>{t('createSubscription')}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
  )
}

const batchActions: Record<SubscriptionBatchAction, string> = {
  disable: 'disable', enable: 'enable', reset_usage: 'resetUsage', reissue: 'reissue', delete: 'delete',
}

function confirmationTitle(pending: PendingSubscriptionAction | null, t: Text) {
  if (pending?.kind === 'single') return t('subscriptionOperator.actions.' + batchActions[pending.action])
  if (pending?.kind === 'batch') return t('rowSelection.reviewAndApply', { defaultValue: 'Confirm bulk operation' })
  if (pending?.kind === 'device-delete') return t('subscriptionDeleteDevice')
  if (pending?.kind === 'devices-reset') return t('subscriptionResetDevices')
  return ''
}

function confirmationDescription(pending: PendingSubscriptionAction | null, t: Text) {
  if (pending?.kind === 'single') return t('subscriptionOperator.singleConfirm.' + batchActions[pending.action])
  if (pending?.kind === 'batch') {
    const action = batchActions[pending.action]
    const message = t('subscriptionOperator.confirmAction', { action: t('subscriptionOperator.actions.' + action) })
    return [t('subscriptionOperator.selected', { count: pending.uuids.length }), message,
      t('subscriptionOperator.confirmHint.' + action)].join(' ')
  }
  return t(pending?.kind === 'devices-reset' ? 'subscriptionResetDevicesWarning' : 'subscriptionDeviceWarning')
}

function CatalogConfirmation({ model }: ModelProps) {
  const focus = useCatalogDialogFocus()
  const { t, pending, setPending, confirm } = model
  return (
    <AlertDialog open={pending !== null} onOpenChange={open => { if (!open) setPending(null) }}>
      <AlertDialogContent {...focus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirmationTitle(pending, t)}</AlertDialogTitle>
          <AlertDialogDescription>{confirmationDescription(pending, t)}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{t('cancel')}</AlertDialogCancel><AlertDialogAction onClick={confirm}>{t('confirm')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function DetailConfirmation({ model, pending }: ModelProps & { pending: PendingSubscriptionAction }) {
  const { t, setPending, confirm } = model
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => { cancel.current?.focus() }, [])
  return <section role="alert" className="space-y-3 rounded-lg border p-4 text-sm">
    <h3 className="font-medium">{confirmationTitle(pending, t)}</h3>
    <p className="text-muted-foreground">{confirmationDescription(pending, t)}</p>
    <div className="flex flex-wrap justify-end gap-2">
      <Button ref={cancel} type="button" variant="outline" onClick={() => setPending(null)}>{t('cancel')}</Button>
      <Button type="button" onClick={confirm}>{t('confirm')}</Button>
    </div>
  </section>
}

function DetailContent({ model, item, close, saving }: ModelProps & { item: Subscription; close: () => void; saving: boolean }) {
  const { pending } = model
  return <>
    {pending && <DetailConfirmation model={model} pending={pending} />}
    <div hidden={!!pending} className="min-w-0">
      <SubscriptionDetailPanels {...{ model, item, close, saving }} />
    </div>
  </>
}

function SelectedSubscription({ model, uuid, close, restoreFocus }: ModelProps & {
  uuid: string; close: () => void; restoreFocus: () => void
}) {
  const { setPending } = model
  useEffect(() => () => setPending(null), [setPending])
  return <SubscriptionDetails uuid={uuid} close={close} restoreFocus={restoreFocus}
    renderContent={(item, saving) => <DetailContent {...{ item, model, close, saving }} />} />
}

export function SubscriptionCatalog() {
  const [params] = useSearchParams()
  const { admin } = useAdmin()
  const { t } = useTranslation()
  const owners = params.getAll('owner')
  const id = owners.length === 1 ? readSubscriptionOwnerId(owners[0]) : null
  if (owners.length && !canPreviewAdminSubscriptions(admin, id)) {
    return <div className="space-y-3 p-4">
      <p role="alert">{t('adminSubscriptionPreview.unavailable')}</p>
      <Link to="/subscriptions" className="text-primary">{t('adminSubscriptionPreview.openCatalog')}</Link>
    </div>
  }
  return <ProductSubscriptionCatalog key={id ?? 'all'} ownerId={id} />
}

function ProductSubscriptionCatalog({ ownerId }: { ownerId: number | null }) {
  const model = useProductSubscriptions(ownerId)
  const { rights: { canCreate }, creating: { openCreate } } = model
  const { uuid, listRoot, close, restoreFocus, remember } = useSubscriptionDetailNavigation()
  return (
    <div className="flex w-full flex-col gap-3" ref={listRoot} tabIndex={-1}>
      <PageHeader title="subscriptions" description="subscriptionsDescription" buttonText={canCreate ? 'createSubscription' : undefined} buttonIcon={Plus} onButtonClick={canCreate ? openCreate : undefined} />
      <Separator />
      <CatalogRows {...{ model, remember }} />
      {uuid && <SelectedSubscription key={uuid} {...{ model, uuid, close, restoreFocus }} />}
      <CreateSubscriptionDialog model={model} />
      {!uuid && <CatalogConfirmation model={model} />}
    </div>
  )
}
