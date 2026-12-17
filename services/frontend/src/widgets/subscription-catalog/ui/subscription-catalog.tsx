import { Copy, Link2, Fingerprint, KeyRound, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { SubscriptionLinks, submitProductSubscription, useProductSubscriptions, type PendingSubscriptionAction, type ProductSubscription, type ProductSubscriptionsModel, type SubscriptionBatchAction } from '@/features/subscriptions'
import PageHeader from '@/shared/ui/page-header'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Badge } from '@/shared/ui/badge'
import { Separator } from '@/shared/ui/separator'
import { Checkbox } from '@/shared/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'

type ModelProps = { model: ProductSubscriptionsModel }
type Text = ProductSubscriptionsModel['t']

function CatalogBulkActions({ model }: ModelProps) {
  const { t, rights, page, batchPending, askBatch } = model
  const { canBulk, canUpdate, canResetUsage, canReissue, canDelete } = rights
  const { list, selectedHasCoreManaged, selectedUuids, setSelectedUuids } = page
  const data = list.data
  if (!canBulk || !data?.items.length) return null
  const togglePageSelection = () => setSelectedUuids(selectedUuids.length === data.items.length ? [] : data.items.map(item => item.uuid))
  return (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3">
            <span className="text-muted-foreground text-sm">{t('bulk.selectedCount', { count: selectedUuids.length, defaultValue: '{{count}} selected' })}</span>
            <Button type="button" variant="outline" size="sm" disabled={batchPending} onClick={togglePageSelection}>
              {selectedUuids.length === data.items.length ? t('deselectAll') : t('subscriptionSelectPage', { defaultValue: 'Select page' })}
            </Button>
            {canUpdate && !selectedHasCoreManaged ? <>
              <Button type="button" variant="outline" size="sm" disabled={!selectedUuids.length || batchPending} onClick={() => askBatch('disable')}>{t('bulk.disable', { defaultValue: 'Disable VPN' })}</Button>
              <Button type="button" variant="outline" size="sm" disabled={!selectedUuids.length || batchPending} onClick={() => askBatch('enable')}>{t('bulk.enable', { defaultValue: 'Enable VPN' })}</Button>
            </> : null}
            {canResetUsage && !selectedHasCoreManaged ? <Button type="button" variant="outline" size="sm" disabled={!selectedUuids.length || batchPending} onClick={() => askBatch('reset_usage')}>{t('bulk.resetUsage', { defaultValue: 'Reset usage' })}</Button> : null}
            {canReissue ? <Button type="button" variant="outline" size="sm" disabled={!selectedUuids.length || batchPending} onClick={() => askBatch('reissue')}>{t('subscriptionRotateCode', { defaultValue: 'Reissue VPN keys' })}</Button> : null}
            {selectedHasCoreManaged ? <span className="text-muted-foreground text-xs">{t('subscriptionCoreOwnedPolicy', { defaultValue: 'Core-managed entitlement and policy changes are synchronized into WayLane; WayLane enforces the committed local state' })}</span> : null}
            {canDelete ? <Button type="button" variant="destructive" size="sm" disabled={!selectedUuids.length || batchPending} onClick={() => askBatch('delete')}>{t('delete', { defaultValue: 'Delete' })}</Button> : null}
          </div>
  )
}

function productDeviceLimit(item: ProductSubscription, t: Text) {
  if (!item.device_tracking) return t('accessEditor.disabled')
  return [item.device_limit === null ? t('accessEditor.inherited') : '', item.effective_device_limit || t('unlimited')].filter(Boolean).join(' · ')
}

function SubscriptionCard({ model, item }: ModelProps & { item: ProductSubscription }) {
  const { t, rights, page, devices, setPending, setLinkId, copyUuid, copyLink, copying } = model
  const { canBulk, canReadDevices, canUpdate } = rights
  const { selectedUuids, toggleSelection } = page
  const { setDeviceSubscription } = devices
  return (
            <article className="bg-card space-y-3 rounded-lg border p-4 shadow-xs">
              <div className="flex flex-wrap items-start justify-between gap-2">
                {canBulk ? <Checkbox checked={selectedUuids.includes(item.uuid)} onCheckedChange={checked => toggleSelection(item.uuid, checked === true)} aria-label={`${t('subscriptions')} ${item.uuid}`} /> : null}
                <div className="min-w-0 flex-1">
                  <p className="text-muted-foreground mb-1 text-xs">{t('subscriptionUuid')}</p>
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 break-all text-xs sm:text-sm">{item.uuid}</code>
                    <Button aria-label={t('subscriptionCopyUuid')} size="icon" variant="ghost" className="shrink-0" onClick={() => void copyUuid(item.uuid)}><Copy className="size-4" /></Button>
                  </div>
                </div>
                <Badge variant={item.entitlement === 'active' ? 'default' : 'secondary'}>{t(`subscriptionState_${item.entitlement}`)}</Badge>
              </div>
              <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
                <div><dt className="text-muted-foreground text-xs">{t('subscriptionExpiry')}</dt><dd>{item.expire_at ? new Date(item.expire_at).toLocaleDateString() : t('unlimited')}</dd></div>
                <div><dt className="text-muted-foreground text-xs">{t('subscriptionDevices')}</dt><dd>{productDeviceLimit(item, t)}</dd></div>
                <div><dt className="text-muted-foreground text-xs">{t('subscriptionTraffic')}</dt><dd>{item.traffic_limit ? `${(item.traffic_limit / (1024 ** 3)).toFixed(2)} GB` : t('unlimited')}</dd></div>
                <div><dt className="text-muted-foreground text-xs">{t('subscriptionTechnicalStatus', { defaultValue: 'Technical status' })}</dt><dd>{item.technical_status || '—'}</dd></div>
              </dl>
              <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                {canReadDevices ? <Button type="button" variant="outline" size="sm" onClick={() => setDeviceSubscription(item)}>
                  <Fingerprint className="mr-2 size-4" />{t('subscriptionManageDevices')}
                </Button> : null}
                <Button type="button" variant="outline" size="sm" onClick={() => void copyLink(item)} disabled={copying === item.uuid}>
                  <Copy className="mr-2 size-4" />{t('subscriptionCopyLink')}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => setLinkId(item.uuid)}>
                  <Link2 className="mr-2 size-4" />{t('subscriptionLinks.title')}
                </Button>
                {canUpdate ? <>
                  <Button type="button" variant="outline" size="sm" onClick={() => setPending({ kind: 'rotate', subscription: item })}>
                    <KeyRound className="mr-2 size-4" />{t('subscriptionRotateCode')}
                  </Button>
                </> : null}
              </div>
            </article>
  )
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

function CatalogRows({ model }: ModelProps) {
  const { t, page: { list } } = model
  return (
    <div className="space-y-3 px-4 pb-6">
      <div className="flex items-center justify-between gap-3">
        <p className="text-muted-foreground text-sm">{list.data ? t('subscriptionRecords', { count: list.data.total }) : t('subscriptionsDescription')}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void list.refetch()} disabled={list.isFetching}>
          <RefreshCw className="mr-2 size-4" />{t('refresh')}
        </Button>
      </div>
      <CatalogBulkActions model={model} />
      {list.isPending ? <p className="text-muted-foreground text-sm">{t('loading')}</p> : null}
      {list.isError ? <p role="alert" className="text-destructive text-sm">{t('subscriptionRequestFailed')}</p> : null}
      {list.data?.items.length === 0 ? <div className="text-muted-foreground rounded-lg border p-6 text-center text-sm">{t('subscriptionEmpty')}</div> : null}
      <div className="grid gap-3 xl:grid-cols-2">
        {list.data?.items.map(item => <SubscriptionCard key={item.uuid} model={model} item={item} />)}
      </div>
      <CatalogPagination model={model} />
    </div>
  )
}

function CreateSubscriptionDialog({ model }: ModelProps) {
  const { t, creating: form } = model
  const { creating, setCreating, create, groupId, setGroupId, groups, deviceLimit, setDeviceLimit, expiresAt, setExpiresAt } = form
  return (
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <DialogHeader><DialogTitle>{t('createSubscription')}</DialogTitle><DialogDescription>{t('subscriptionCreateDescription')}</DialogDescription></DialogHeader>
          <form className="space-y-4" onSubmit={event => submitProductSubscription(event, form)}>
            <label className="block space-y-1 text-sm">
              <span>{t('subscriptionGroup')}</span>
              <Select value={groupId} onValueChange={setGroupId}>
                <SelectTrigger><SelectValue placeholder={t('subscriptionSelectGroup')} /></SelectTrigger>
                <SelectContent>{groups.data?.groups.filter(group => !group.is_disabled).map(group => <SelectItem key={group.id} value={String(group.id)}>{group.name}</SelectItem>)}</SelectContent>
              </Select>
            </label>
            <label className="block space-y-1 text-sm"><span>{t('subscriptionDevices')}</span><Input inputMode="numeric" type="number" min={1} value={deviceLimit} onChange={event => setDeviceLimit(event.target.value)} placeholder={t('unlimited')} /></label>
            <label className="block space-y-1 text-sm"><span>{t('subscriptionExpiry')}</span><Input type="datetime-local" value={expiresAt} onChange={event => setExpiresAt(event.target.value)} /></label>
            <p className="text-muted-foreground text-xs">{t('subscriptionCreatedInactive')}</p>
            <DialogFooter><Button type="button" variant="outline" onClick={() => setCreating(false)}>{t('cancel')}</Button><Button type="submit" disabled={!groupId || create.isPending}>{t('createSubscription')}</Button></DialogFooter>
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

function batchLabels(t: Text): Record<SubscriptionBatchAction, string> {
  return {
    disable: t('subscriptionBatchDisable', { defaultValue: 'Disable VPN' }),
    enable: t('subscriptionBatchEnable', { defaultValue: 'Enable VPN' }),
    reset_usage: t('subscriptionBatchResetUsage', { defaultValue: 'Reset traffic' }),
    reissue: t('subscriptionBatchReissue', { defaultValue: 'Reissue VPN keys' }),
    delete: t('subscriptionBatchDelete', { defaultValue: 'Delete subscriptions' }),
  }
}

function confirmationTitle(pending: PendingSubscriptionAction | null, t: Text) {
  if (pending?.kind === 'batch') return t('bulk.reviewAndApply', { defaultValue: 'Confirm bulk operation' })
  return pending?.kind === 'rotate' ? t('subscriptionRotateCode') : t('subscriptionManageDevices')
}

function confirmationDescription(pending: PendingSubscriptionAction | null, t: Text, labels: Record<SubscriptionBatchAction, string>) {
  if (pending?.kind === 'batch') return `${pending.uuids.length} ${t('subscriptions')}: ${labels[pending.action]}. ${t('subscriptionBulkWarning', { defaultValue: 'Commercial access remains controlled by VPN Core.' })}`
  return pending?.kind === 'rotate' ? t('subscriptionRotateWarning') : t('subscriptionDeviceWarning')
}

function CatalogConfirmation({ model }: ModelProps) {
  const { t, pending, setPending, confirm } = model
  return (
    <AlertDialog open={pending !== null} onOpenChange={open => { if (!open) setPending(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirmationTitle(pending, t)}</AlertDialogTitle>
          <AlertDialogDescription>{confirmationDescription(pending, t, batchLabels(t))}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{t('cancel')}</AlertDialogCancel><AlertDialogAction onClick={confirm}>{t('confirm')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function SubscriptionCatalog() {
  const model = useProductSubscriptions()
  const { linkId, setLinkId, rights: { canUpdate, canCreate }, creating: { openCreate } } = model
  return (
    <div className="flex w-full flex-col gap-3">
      <PageHeader title="subscriptions" description="subscriptionsDescription" buttonText={canCreate ? 'createSubscription' : undefined} buttonIcon={Plus} onButtonClick={canCreate ? openCreate : undefined} />
      <Separator />
      <CatalogRows model={model} />
      {linkId && <SubscriptionLinks uuid={linkId} editable={canUpdate} close={() => setLinkId(null)} />}
      <CreateSubscriptionDialog model={model} />
      <SubscriptionDevicesDialog model={model} />
      <CatalogConfirmation model={model} />
    </div>
  )
}
