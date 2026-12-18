import { useRef, useState } from 'react'
import { CircleCheck, CircleMinus, Copy, Fingerprint, KeyRound, Link2, Plus, RefreshCw, Trash2 } from 'lucide-react'
import {
  safeSubscriptionDetail, SubscriptionDetails, SubscriptionGroupPicker, SubscriptionLinks, submitProductSubscription,
  useProductSubscriptions, type PendingSubscriptionAction, type ProductSubscription, type ProductSubscriptionsModel, type SubscriptionBatchAction,
} from '@/features/subscriptions'
import PageHeader from '@/shared/ui/page-header'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Badge } from '@/shared/ui/badge'
import { Separator } from '@/shared/ui/separator'
import { Checkbox } from '@/shared/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import ViewToggle, { type ViewMode } from '@/shared/ui/view-toggle'
import { useIsMobile } from '@/shared/lib/use-mobile'

type ModelProps = { model: ProductSubscriptionsModel }
type Text = ProductSubscriptionsModel['t']
type OpenItem = { openItem: (uuid: string, trigger: HTMLElement) => void }
type ItemProps = ModelProps & OpenItem & { item: ProductSubscription }
const viewModeKey = 'view-mode:subscriptions'

function useCatalogViewMode() {
  const mobile = useIsMobile()
  const [stored, setStored] = useState<ViewMode | undefined>(() => {
    const value = typeof window !== 'undefined' ? window.localStorage.getItem(viewModeKey) : null
    return value === 'list' || value === 'grid' ? value : undefined
  })
  const choose = (view: ViewMode) => { setStored(view); window.localStorage.setItem(viewModeKey, view) }
  return { mode: stored ?? (mobile ? 'grid' : 'list'), choose }
}

function CatalogBulkActions({ model }: ModelProps) {
  const { t, rights, page, batchPending, askBatch } = model
  const { canBulk, canUpdate, canResetUsage, canReissue, canDelete } = rights
  const { list, selectedHasCoreManaged, selectedUuids, setSelectedUuids } = page
  const data = list.data
  if (!canBulk || !data?.items.length) return null
  const togglePageSelection = () => setSelectedUuids(selectedUuids.length === data.items.length ? [] : data.items.map(item => item.uuid))
  return (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3">
            <span className="text-muted-foreground text-sm">{t('subscriptionOperator.selected', { count: selectedUuids.length })}</span>
            <Button type="button" variant="outline" size="sm" disabled={batchPending} onClick={togglePageSelection}>
              {selectedUuids.length === data.items.length ? t('deselectAll') : t('subscriptionOperator.selectPage')}
            </Button>
            {canUpdate && !selectedHasCoreManaged ? <>
              <Button type="button" variant="outline" size="sm" disabled={!selectedUuids.length || batchPending} onClick={() => askBatch('disable')}>{t('subscriptionOperator.actions.disable')}</Button>
              <Button type="button" variant="outline" size="sm" disabled={!selectedUuids.length || batchPending} onClick={() => askBatch('enable')}>{t('subscriptionOperator.actions.enable')}</Button>
            </> : null}
            {canResetUsage && !selectedHasCoreManaged ? <Button type="button" variant="outline" size="sm" disabled={!selectedUuids.length || batchPending} onClick={() => askBatch('reset_usage')}>{t('subscriptionOperator.actions.resetUsage')}</Button> : null}
            {canReissue ? <Button type="button" variant="outline" size="sm" disabled={!selectedUuids.length || batchPending} onClick={() => askBatch('reissue')}>{t('subscriptionOperator.actions.reissue')}</Button> : null}
            {selectedHasCoreManaged ? <span className="text-muted-foreground text-xs">{t('subscriptionOperator.managedSelection')}</span> : null}
            {canDelete ? <Button type="button" variant="destructive" size="sm" disabled={!selectedUuids.length || batchPending} onClick={() => askBatch('delete')}>{t('subscriptionOperator.actions.delete')}</Button> : null}
          </div>
  )
}

function productDeviceLimit(item: ProductSubscription, t: Text) {
  if (!item.device_tracking) return t('accessEditor.disabled')
  return [item.device_limit === null ? t('accessEditor.inherited') : '', item.effective_device_limit || t('unlimited')].filter(Boolean).join(' · ')
}

function trafficLimit(item: ProductSubscription, t: Text) {
  if (!item.traffic_limit) return t('unlimited')
  const units = ['bytes', 'kibibytes', 'mebibytes', 'gibibytes', 'tebibytes', 'pebibytes']
  const order = Math.min(units.length - 1, Math.floor(Math.log(item.traffic_limit) / Math.log(1024)))
  const amount = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(item.traffic_limit / (1024 ** order))
  return t('subscriptionOperator.units.' + units[order], { amount })
}

function technicalStatus(item: ProductSubscription, t: Text) {
  const key = item.technical_status || 'unknown'
  const supported = ['active', 'disabled', 'on_hold', 'limited', 'expired']
  return t('subscriptionOperator.technicalStates.' + (supported.includes(key) ? key : 'unknown'))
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

function CatalogItemIdentity({ model: { t, copyUuid }, item, openItem }: ItemProps) {
  return <div className="flex min-w-0 items-center gap-1">
    <button className="min-w-0 break-all text-start font-mono text-xs underline underline-offset-2" type="button"
      onClick={event => openItem(item.uuid, event.currentTarget)} aria-label={t('subscriptionOperator.openDetails') + ': ' + item.uuid}>{item.uuid}</button>
    <Button aria-label={t('subscriptionCopyUuid')} size="icon" variant="ghost" className="shrink-0"
      onClick={() => void copyUuid(item.uuid)}><Copy aria-hidden="true" className="size-4" /></Button>
  </div>
}

function CatalogItemActions({ model, item, openItem }: ItemProps) {
  const { t, rights: { canReadDevices, canUpdate }, devices, setPending, setLinkId, copyLink, copying } = model
  return <div className="flex flex-wrap items-center gap-2">
    <Button type="button" variant="outline" size="sm" onClick={event => openItem(item.uuid, event.currentTarget)}>{t('subscriptionOperator.openDetails')}</Button>
    {canReadDevices && <Button type="button" variant="outline" size="sm" onClick={() => devices.setDeviceSubscription(item)}>
      <Fingerprint aria-hidden="true" className="size-4" />{t('subscriptionManageDevices')}
    </Button>}
    <Button type="button" variant="outline" size="sm" onClick={() => void copyLink(item)} disabled={copying === item.uuid}>
      <Copy aria-hidden="true" className="size-4" />{t('subscriptionCopyLink')}
    </Button>
    <Button type="button" variant="outline" size="sm" onClick={() => setLinkId(item.uuid)}>
      <Link2 aria-hidden="true" className="size-4" />{t('subscriptionLinks.title')}
    </Button>
    {canUpdate && <Button type="button" variant="outline" size="sm" onClick={() => setPending({ kind: 'rotate', subscription: item })}>
      <KeyRound aria-hidden="true" className="size-4" />{t('subscriptionRotateCode')}
    </Button>}
  </div>
}

function SubscriptionCard(props: ItemProps) {
  const { model: { t, rights }, item } = props
  return <article className="bg-card space-y-3 rounded-lg border p-4 shadow-xs">
    <div className="flex flex-wrap items-center gap-2">
      {rights.canBulk && <CatalogItemCheck {...props} />}
      <CatalogueIdentity {...props} />
      <EntitlementBadge {...props} />
    </div>
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
      <div><dt className="text-muted-foreground text-xs">{t('subscriptionExpiry')}</dt><dd>{expiry(item, t)}</dd></div>
      <div><dt className="text-muted-foreground text-xs">{t('subscriptionDevices')}</dt><dd>{productDeviceLimit(item, t)}</dd></div>
      <div><dt className="text-muted-foreground text-xs">{t('subscriptionTraffic')}</dt><dd>{trafficLimit(item, t)}</dd></div>
      <div><dt className="text-muted-foreground text-xs">{t('subscriptionOperator.technicalStatus')}</dt><dd>{technicalStatus(item, t)}</dd></div>
    </dl>
    <div className="border-t pt-3"><CatalogItemActions {...props} /></div>
  </article>
}

function CatalogueIdentity(props: ItemProps) {
  return <div className="min-w-0 flex-1"><CatalogItemIdentity {...props} /></div>
}

function expiry(item: ProductSubscription, t: Text) {
  return item.expire_at ? new Date(item.expire_at).toLocaleDateString() : t('unlimited')
}

function SubscriptionTableRow(props: ItemProps) {
  const { model: { t, rights }, item } = props
  return <TableRow>
    {rights.canBulk && <TableCell><CatalogItemCheck {...props} /></TableCell>}
    <TableCell><CatalogItemIdentity {...props} /></TableCell>
    <TableCell><EntitlementBadge {...props} /></TableCell>
    <TableCell>{technicalStatus(item, t)}</TableCell>
    <TableCell>{expiry(item, t)}</TableCell>
    <TableCell>{productDeviceLimit(item, t)}</TableCell>
    <TableCell>{trafficLimit(item, t)}</TableCell>
    <TableCell><CatalogItemActions {...props} /></TableCell>
  </TableRow>
}

function SubscriptionTable({ model, openItem }: ModelProps & OpenItem) {
  const { t, rights, page } = model
  return <div className="rounded border">
    <Table className="min-w-[760px]" aria-label={t('subscriptions')}>
      <TableHeader><TableRow>
        {rights.canBulk && <TableHead scope="col"><span className="sr-only">{t('subscriptionOperator.selectPage')}</span></TableHead>}
        {['subscriptionUuid', 'subscriptionOperator.entitlementLabel', 'subscriptionOperator.technicalStatus',
          'subscriptionExpiry', 'subscriptionDevices', 'subscriptionTraffic', 'actions'].map(key =>
          <TableHead scope="col" key={key}>{t(key)}</TableHead>)}
      </TableRow></TableHeader>
      <TableBody>{page.list.data?.items.map(item => <SubscriptionTableRow key={item.uuid} {...{ item, model, openItem }} />)}</TableBody>
    </Table>
  </div>
}

function CatalogPagination({ model }: ModelProps) {
  const { t, page: { pageSize, offset, list, changePage } } = model
  if (!list.data || list.data.total <= pageSize) return null
  const { total } = list.data
  return (
    <nav className="flex items-center justify-between gap-3" aria-label={t('subscriptions')}>
      <Button type="button" variant="outline" disabled={offset === 0} onClick={() => changePage(Math.max(0, offset - pageSize))}>{t('previous')}</Button>
      <span className="text-muted-foreground text-sm">{Math.min(offset + 1, total)}–{Math.min(offset + pageSize, total)} / {total}</span>
      <Button type="button" variant="outline" disabled={offset + pageSize >= total} onClick={() => changePage(offset + pageSize)}>{t('next')}</Button>
    </nav>
  )
}

function CatalogRows({ model, openItem }: ModelProps & OpenItem) {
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
      <CatalogBulkActions model={model} />
      {list.isPending ? <p className="text-muted-foreground text-sm">{t('loading')}</p> : null}
      {list.isError ? <p role="alert" className="text-destructive text-sm">{t('subscriptionRequestFailed')}</p> : null}
      {list.data?.items.length === 0 ? <div className="text-muted-foreground rounded-lg border p-6 text-center text-sm">{t('subscriptionEmpty')}</div> : null}
      {!!list.data?.items.length && (mode === 'list' ? <SubscriptionTable {...{ model, openItem }} /> :
        <div className="grid gap-3 xl:grid-cols-2">
          {list.data.items.map(item => <SubscriptionCard key={item.uuid} {...{ model, item, openItem }} />)}
        </div>)}
      <CatalogPagination model={model} />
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
  const { t, rights: { canManageDevices }, devices: state, setPending } = model
  const { devices, deviceSubscription, setDeviceSubscription } = state
  return (

      <Dialog open={deviceSubscription !== null} onOpenChange={open => { if (!open) setDeviceSubscription(null) }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('subscriptionManageDevices')}</DialogTitle>
            <DialogDescription>{deviceSubscription?.uuid}</DialogDescription>
          </DialogHeader>
          {devices.isPending ? <p className="text-muted-foreground text-sm">{t('loading')}</p> : null}
          {devices.isError ? <p role="alert" className="text-destructive text-sm">{t('subscriptionRequestFailed')}</p> : null}
          {devices.data?.devices.length === 0 ? <p className="text-muted-foreground text-sm">{t('subscriptionNoDevices')}</p> : null}
          <div className="space-y-2">
            {devices.data?.devices.map(device => <div key={device.hwid} className="flex items-start justify-between gap-3 rounded-lg border p-3">
              <div className="min-w-0 space-y-1 text-sm">
                <div className="font-medium break-words">{device.device_model || device.device_os || t('subscriptionUnknownDevice')}</div>
                <p className="text-muted-foreground break-all font-mono text-xs">{device.hwid}</p>
                <p className="text-muted-foreground text-xs">{device.device_os || ''} {device.os_version || ''}</p>
              </div>
              {canManageDevices && deviceSubscription ? <Button type="button" size="icon" variant="ghost" aria-label={t('subscriptionDeleteDevice')} onClick={() => setPending({ kind: 'device-delete', subscription: deviceSubscription, hwid: device.hwid })}><Trash2 className="size-4" /></Button> : null}
            </div>)}
          </div>
          {canManageDevices && deviceSubscription && !!devices.data?.count ? <DialogFooter>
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
  if (pending?.kind === 'batch') return t('bulk.reviewAndApply', { defaultValue: 'Confirm bulk operation' })
  return pending?.kind === 'rotate' ? t('subscriptionRotateCode') : t('subscriptionManageDevices')
}

function confirmationDescription(pending: PendingSubscriptionAction | null, t: Text) {
  if (pending?.kind === 'batch') {
    const action = batchActions[pending.action]
    const message = t('subscriptionOperator.confirmAction', { action: t('subscriptionOperator.actions.' + action) })
    return [t('subscriptionOperator.selected', { count: pending.uuids.length }), message,
      t('subscriptionOperator.confirmHint.' + action)].join(' ')
  }
  return pending?.kind === 'rotate' ? t('subscriptionRotateWarning') : t('subscriptionDeviceWarning')
}

function CatalogConfirmation({ model }: ModelProps) {
  const { t, pending, setPending, confirm } = model
  return (
    <AlertDialog open={pending !== null} onOpenChange={open => { if (!open) setPending(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirmationTitle(pending, t)}</AlertDialogTitle>
          <AlertDialogDescription>{confirmationDescription(pending, t)}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{t('cancel')}</AlertDialogCancel><AlertDialogAction onClick={confirm}>{t('confirm')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function SubscriptionCatalog() {
  const model = useProductSubscriptions()
  const { linkId, setLinkId, rights: { canUpdate, canCreate }, creating: { openCreate } } = model
  const [detailUuid, setDetailUuid] = useState<string | null>(null)
  const detailTrigger = useRef<HTMLElement | null>(null)
  const openItem = (uuid: string, trigger: HTMLElement) => { detailTrigger.current = trigger; setDetailUuid(uuid) }
  return (
    <div className="flex w-full flex-col gap-3">
      <PageHeader title="subscriptions" description="subscriptionsDescription" buttonText={canCreate ? 'createSubscription' : undefined} buttonIcon={Plus} onButtonClick={canCreate ? openCreate : undefined} />
      <Separator />
      <CatalogRows {...{ model, openItem }} />
      {detailUuid && <SubscriptionDetails uuid={detailUuid} close={() => setDetailUuid(null)}
        restoreFocus={() => detailTrigger.current?.focus()} />}
      {linkId && <SubscriptionLinks uuid={linkId} editable={canUpdate} close={() => setLinkId(null)} />}
      <CreateSubscriptionDialog model={model} />
      <SubscriptionDevicesDialog model={model} />
      <CatalogConfirmation model={model} />
    </div>
  )
}
