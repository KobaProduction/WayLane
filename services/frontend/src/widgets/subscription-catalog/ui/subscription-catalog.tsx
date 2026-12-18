import { type Subscription, subscriptionStatusKey } from '@/entities/subscription'
import { canPreviewAdminSubscriptions, useAdmin } from '@/entities/administrator'
import { readSubscriptionOwnerId } from '@/shared/lib/subscription-owner-location'
import { useEffect, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { ChevronRight, CircleCheck, CircleMinus, Plus, RefreshCw, Trash2 } from 'lucide-react'
import {
  safeSubscriptionDetail, SubscriptionCatalogFilters, SubscriptionDetails, SubscriptionGroupPicker, SubscriptionLinks, SubscriptionPaymentAction, SubscriptionTrafficUsage, submitProductSubscription, useProductSubscriptions, type PendingSubscriptionAction, type ProductSubscriptionsModel, type SubscriptionBatchAction,
} from '@/features/subscriptions'
import PageHeader from '@/shared/ui/page-header'
import { Button } from '@/shared/ui/button'
import { BoundedPageNavigation } from '@/shared/ui/bounded-page-navigation'
import { Input } from '@/shared/ui/input'
import { Badge } from '@/shared/ui/badge'
import { Separator } from '@/shared/ui/separator'
import { Checkbox } from '@/shared/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import ViewToggle, { type ViewMode } from '@/shared/ui/view-toggle'

import { openFromRow, useCatalogDialogFocus, useSubscriptionDetailNavigation } from '../model/use-subscription-detail-navigation'
import { subscriptionDetailSearch } from '../model/subscription-detail-location'
import { SubscriptionDetailActions } from './subscription-detail-actions'
import { SubscriptionOwnerPreview } from './subscription-owner-preview'

type ModelProps = { model: ProductSubscriptionsModel }
type Text = ProductSubscriptionsModel['t']
type OpenItem = { remember: (trigger: HTMLElement) => void }
type ItemProps = ModelProps & OpenItem & { item: Subscription }
const viewModeKey = 'view-mode:subscriptions'

function useCatalogViewMode() {
  const [stored, setStored] = useState<ViewMode | undefined>(() => {
    const value = typeof window !== 'undefined' ? window.localStorage.getItem(viewModeKey) : null
    return value === 'list' || value === 'grid' ? value : undefined
  })
  const choose = (view: ViewMode) => { setStored(view); window.localStorage.setItem(viewModeKey, view) }
  return { mode: stored ?? 'list', choose }
}

function CatalogBulkActions({ model }: ModelProps) {
  const { t, rights, page, batchPending, askBatch } = model
  const { canBulk, canUpdate, canResetUsage, canReissue, canDelete } = rights
  const { list, selectedHasCoreManaged, selectedUuids, setSelectedUuids } = page
  const data = list.data
  if (!canBulk || !data?.items.length) return null
  const togglePageSelection = () => setSelectedUuids(selectedUuids.length === data.items.length ? [] : data.items.map(item => item.uuid))
  return (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground text-sm">{t('subscriptionOperator.selected', { count: selectedUuids.length })}</span>
            <Button type="button" variant="outline" size="sm" disabled={batchPending} onClick={togglePageSelection}>
              {selectedUuids.length === data.items.length ? t('deselectAll') : t('subscriptionOperator.selectPage')}
            </Button>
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

function productDeviceLimit(item: Subscription, t: Text) {
  if (!item.device_tracking) return t('accessEditor.disabled')
  return [item.device_limit === null ? t('accessEditor.inherited') : '', item.effective_device_limit || t('unlimited')].filter(Boolean).join(' · ')
}

function EntitlementBadge({ model: { t }, item }: Pick<ItemProps, 'model' | 'item'>) {
  const active = item.entitlement === 'active'
  const Icon = active ? CircleCheck : CircleMinus
  return <Badge variant={active ? 'default' : 'secondary'}><Icon aria-hidden="true" />
    {t(`subscriptionState_${item.entitlement}`)}
  </Badge>
}

function CatalogItemCheck({ model: { t, page }, item }: Pick<ItemProps, 'model' | 'item'>) {
  return <Checkbox checked={page.selectedUuids.includes(item.uuid)}
    onCheckedChange={checked => page.toggleSelection(item.uuid, checked === true)} aria-label={`${t('subscriptions')} ${item.uuid}`} />
}

function CatalogItemIdentity({ model: { t }, item, remember }: ItemProps) {
  const { search } = useLocation()
  return <Link to={{ search: subscriptionDetailSearch(search, item.uuid) }} preventScrollReset
    state={{ subscriptionDetailFromList: true }} data-subscription-link={item.uuid}
    onClick={event => remember(event.currentTarget)} aria-haspopup="dialog"
    aria-label={t('subscriptionOperator.openDetails') + ': ' + item.uuid}
    className="text-primary inline-flex max-w-full items-center gap-1 rounded-sm text-start font-mono text-xs font-medium underline-offset-2 hover:underline focus-visible:outline-2">
    <bdi className="min-w-0 break-all">{item.uuid}</bdi>
    <ChevronRight className="size-4 shrink-0 rtl:rotate-180" aria-hidden="true" />
  </Link>
}

function SubscriptionCard(props: ItemProps) {
  const { model: { t, rights }, item } = props
  return <article className="bg-card hover:border-primary/40 cursor-pointer space-y-3 rounded-lg border p-4 shadow-xs" onClick={openFromRow}>
    <div className="flex flex-wrap items-center gap-2">
      {rights.canBulk && <CatalogItemCheck {...props} />}
      <CatalogueIdentity {...props} />
      <EntitlementBadge {...props} />
    </div>
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
      <div><dt className="text-muted-foreground text-xs">{t('subscriptionExpiry')}</dt><dd>{expiry(item, t)}</dd></div>
      <div><dt className="text-muted-foreground text-xs">{t('subscriptionDevices')}</dt><dd>{productDeviceLimit(item, t)}</dd></div>
      <div><dt className="text-muted-foreground text-xs">{t('subscriptionBrowse.traffic')}</dt><dd><SubscriptionTrafficUsage item={item} /></dd></div>
      <div><dt className="text-muted-foreground text-xs">{t('subscriptionOperator.technicalStatus')}</dt><dd>{t(subscriptionStatusKey(item.technical_status))}</dd></div>
    </dl>
  </article>
}

function CatalogueIdentity(props: ItemProps) {
  return <div className="min-w-0 flex-1"><CatalogItemIdentity {...props} /></div>
}

function expiry(item: Subscription, t: Text) {
  return item.expire_at ? new Date(item.expire_at).toLocaleDateString() : t('unlimited')
}

function SubscriptionTableRow(props: ItemProps) {
  const { model: { t, rights }, item } = props
  return <TableRow onClick={openFromRow} className="cursor-pointer">
    {rights.canBulk && <TableCell data-selection-cell><CatalogItemCheck {...props} /></TableCell>}
    <TableCell><CatalogItemIdentity {...props} /></TableCell>
    <TableCell className="whitespace-normal"><EntitlementBadge {...props} /></TableCell>
    <TableCell className="hidden md:table-cell">{t(subscriptionStatusKey(item.technical_status))}</TableCell>
    <TableCell className="hidden md:table-cell">{expiry(item, t)}</TableCell>
    <TableCell className="hidden md:table-cell">{productDeviceLimit(item, t)}</TableCell>
    <TableCell className="whitespace-normal"><SubscriptionTrafficUsage item={item} /></TableCell>
  </TableRow>
}

const catalogColumns = [
  { label: 'subscriptionUuid', css: 'w-2/5 whitespace-normal md:w-1/4' },
  { label: 'subscriptionOperator.entitlementLabel', css: 'whitespace-normal' },
  { label: 'subscriptionOperator.technicalStatus', css: 'hidden whitespace-normal md:table-cell' },
  { label: 'subscriptionExpiry', css: 'hidden whitespace-normal md:table-cell' },
  { label: 'subscriptionDevices', css: 'hidden whitespace-normal md:table-cell' },
  { label: 'subscriptionBrowse.traffic', css: 'whitespace-normal' },
]

function SubscriptionTable({ model, remember }: ModelProps & OpenItem) {
  const { t, rights, page } = model
  return <div className="rounded border">
    <Table className="table-fixed" aria-label={t('subscriptions')}>
      <TableHeader><TableRow>
        {rights.canBulk && <TableHead scope="col" className="w-10"><span className="sr-only">{t('subscriptionOperator.selectPage')}</span></TableHead>}
        {catalogColumns.map(({ label, css }) => <TableHead scope="col" key={label} className={css}>{t(label)}</TableHead>)}
      </TableRow></TableHeader>
      <TableBody>{page.list.data?.items.map(item => <SubscriptionTableRow key={item.uuid} {...{ item, model, remember }} />)}</TableBody>
    </Table>
  </div>
}

function CatalogRows({ model, remember }: ModelProps & OpenItem) {
  const { t, page: { list } } = model
  const { mode, choose } = useCatalogViewMode()
  return (
    <div className="space-y-3 px-4 pb-6">
      <div className="flex items-center justify-between gap-3">
        <p className="text-muted-foreground text-sm">{list.data ? t('subscriptionRecords', { count: list.data.total }) : t('subscriptionsDescription')}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <ViewToggle value={mode} onChange={choose} />
          <Button type="button" variant="outline" size="sm" onClick={() => void list.refetch()} disabled={list.isFetching}>
            <RefreshCw aria-hidden="true" className="size-4" />{t('subscriptionOperator.refresh')}
          </Button>
        </div>
      </div>
      <SubscriptionCatalogFilters filters={model.page.filters} onChange={model.page.filter} canFilterGroups={model.rights.canFilterGroups} />
      <CatalogBulkActions model={model} />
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
            <SubscriptionGroupPicker selected={groupIds} onSelect={setGroupIds} />
            {create.isError && <p role="alert" className="text-destructive text-sm">
              {t('subscriptionOperator.createFailed')}{detail ? ': ' + detail : '.'}
            </p>}
            <label className="block space-y-1 text-sm"><span>{t('subscriptionDevices')}</span><Input inputMode="numeric" type="number" min={1} value={deviceLimit} onChange={event => setDeviceLimit(event.target.value)} placeholder={t('unlimited')} /></label>
            <label className="block space-y-1 text-sm"><span>{t('subscriptionExpiry')}</span><Input type="datetime-local" value={expiresAt} onChange={event => setExpiresAt(event.target.value)} /></label>
            <p className="text-muted-foreground text-xs">{t('subscriptionCreatedInactive')}</p>
            <DialogFooter><Button type="button" variant="outline" disabled={create.isPending} onClick={() => setCreating(false)}>{t('cancel')}</Button><Button type="submit" disabled={!groupIds.length || create.isPending}>{t('createSubscription')}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
  )
}

function SubscriptionDevicesDialog({ model }: ModelProps) {
  const focus = useCatalogDialogFocus()
  const { t, rights: { canManageDevices }, devices: state, setPending } = model
  const { devices, deviceSubscription, setDeviceSubscription } = state
  const data = devices.isSuccess ? devices.data : undefined
  return (

      <Dialog open={deviceSubscription !== null} onOpenChange={open => { if (!open) setDeviceSubscription(null) }}>
        <DialogContent {...focus} className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('subscriptionManageDevices')}</DialogTitle>
            <DialogDescription>{deviceSubscription?.uuid}</DialogDescription>
          </DialogHeader>
          {devices.isPending ? <p className="text-muted-foreground text-sm">{t('loading')}</p> : null}
          {devices.isError ? <p role="alert" className="text-destructive text-sm">{t('subscriptionRequestFailed')}</p> : null}
          {data?.devices.length === 0 ? <p className="text-muted-foreground text-sm">{t('subscriptionNoDevices')}</p> : null}
          <div className="space-y-2">
            {data?.devices.map(device => <div key={device.hwid} className="flex items-start justify-between gap-3 rounded-lg border p-3">
              <div className="min-w-0 space-y-1 text-sm">
                <div className="font-medium break-words">{device.device_model || device.device_os || t('subscriptionUnknownDevice')}</div>
                <p className="text-muted-foreground break-all font-mono text-xs">{device.hwid}</p>
                <p className="text-muted-foreground text-xs">{device.device_os || ''} {device.os_version || ''}</p>
              </div>
              {canManageDevices && deviceSubscription ? <Button type="button" size="icon" variant="ghost" aria-label={t('subscriptionDeleteDevice')} onClick={() => setPending({ kind: 'device-delete', subscription: deviceSubscription, hwid: device.hwid })}><Trash2 className="size-4" /></Button> : null}
            </div>)}
          </div>
          {canManageDevices && deviceSubscription && !!data?.count ? <DialogFooter>
            <Button type="button" variant="destructive" onClick={() => setPending({ kind: 'devices-reset', subscription: deviceSubscription })}>{t('subscriptionResetDevices')}</Button>
          </DialogFooter> : null}
        </DialogContent>
      </Dialog>
  )
}

const batchActions: Record<SubscriptionBatchAction, string> = {
  disable: 'disable', enable: 'enable', reset_usage: 'resetUsage', reissue: 'reissue', delete: 'delete',
}

function confirmationTitle(pending: PendingSubscriptionAction | null, t: Text) {
  if (pending?.kind === 'single') return t('subscriptionOperator.actions.' + batchActions[pending.action])
  if (pending?.kind === 'batch') return t('bulk.reviewAndApply', { defaultValue: 'Confirm bulk operation' })
  return pending?.kind === 'rotate' ? t('subscriptionRotateCode') : t('subscriptionManageDevices')
}

function confirmationDescription(pending: PendingSubscriptionAction | null, t: Text) {
  if (pending?.kind === 'single') return t('subscriptionOperator.singleConfirm.' + batchActions[pending.action])
  if (pending?.kind === 'batch') {
    const action = batchActions[pending.action]
    const message = t('subscriptionOperator.confirmAction', { action: t('subscriptionOperator.actions.' + action) })
    return [t('subscriptionOperator.selected', { count: pending.uuids.length }), message,
      t('subscriptionOperator.confirmHint.' + action)].join(' ')
  }
  return pending?.kind === 'rotate' ? t('subscriptionRotateWarning') : t('subscriptionDeviceWarning')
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

function SelectedSubscription({ model, uuid, close, restoreFocus }: ModelProps & {
  uuid: string; close: () => void; restoreFocus: () => void
}) {
  const { setLinkId, devices: { setDeviceSubscription }, setPending } = model
  useEffect(() => () => {
    setLinkId(null)
    setDeviceSubscription(null)
    setPending(null)
  }, [setLinkId, setDeviceSubscription, setPending])
  return <SubscriptionDetails uuid={uuid} close={close} restoreFocus={restoreFocus}
    renderTools={item => <>
      <SubscriptionPaymentAction item={item} />
      <SubscriptionDetailActions item={item} model={model} />
      {model.linkId === uuid && <SubscriptionLinks uuid={uuid} editable={model.rights.canUpdate}
        restoreFocus={model.restoreLinksFocus} close={() => setLinkId(null)} />}
      {model.rights.canReadDevices && model.devices.deviceSubscription?.uuid === uuid && <SubscriptionDevicesDialog model={model} />}
      <CatalogConfirmation model={model} />
    </>} />
}

export function SubscriptionCatalog() {
  const [params] = useSearchParams()
  const { admin } = useAdmin()
  if (!params.has('owner')) return <ProductSubscriptionCatalog />
  const owners = params.getAll('owner')
  const id = owners.length === 1 ? readSubscriptionOwnerId(owners[0]) : null
  const allowed = canPreviewAdminSubscriptions(admin, id)
  return <SubscriptionOwnerPreview ownerId={allowed ? id : null} />
}

function ProductSubscriptionCatalog() {
  const model = useProductSubscriptions()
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
