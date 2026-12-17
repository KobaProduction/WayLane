import { useTranslation } from 'react-i18next'
import { Trash2 } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import type { BatchAction } from '../api/catalog'
import type { SubscriptionCatalogModel } from '../model/use-subscription-catalog'

export function SubscriptionCreateDialog({ creation }: Pick<SubscriptionCatalogModel, 'creation'>) {
  const { t } = useTranslation()
  const {
    creating, setCreating, groups, groupId, setGroupId, deviceLimit, setDeviceLimit,
    expiresAt, setExpiresAt, submitCreate, isPending,
  } = creation
  return (
    <Dialog open={creating} onOpenChange={setCreating}>
      <DialogContent>
        <DialogHeader><DialogTitle>{t('createSubscription')}</DialogTitle><DialogDescription>{t('subscriptionCreateDescription')}</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={submitCreate}>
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
          <DialogFooter><Button type="button" variant="outline" onClick={() => setCreating(false)}>{t('cancel')}</Button><Button type="submit" disabled={!groupId || isPending}>{t('createSubscription')}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function SubscriptionDevicesDialog({ deviceManager }: Pick<SubscriptionCatalogModel, 'deviceManager'>) {
  const { t } = useTranslation()
  const { deviceSubscription, setDeviceSubscription, devices, canManageDevices, setPending } = deviceManager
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

export function SubscriptionConfirmationDialog({ confirmation }: Pick<SubscriptionCatalogModel, 'confirmation'>) {
  const { t } = useTranslation()
  const { pending, setPending, confirm } = confirmation
  const batchLabels: Record<BatchAction, string> = {
    disable: t('subscriptionBatchDisable', { defaultValue: 'Disable VPN' }),
    enable: t('subscriptionBatchEnable', { defaultValue: 'Enable VPN' }),
    reset_usage: t('subscriptionBatchResetUsage', { defaultValue: 'Reset traffic' }),
    reissue: t('subscriptionBatchReissue', { defaultValue: 'Reissue VPN keys' }),
    delete: t('subscriptionBatchDelete', { defaultValue: 'Delete subscriptions' }),
  }
  return (
    <AlertDialog open={pending !== null} onOpenChange={open => { if (!open) setPending(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{pending?.kind === 'batch' ? t('bulk.reviewAndApply', { defaultValue: 'Confirm bulk operation' }) : pending?.kind === 'rotate' ? t('subscriptionRotateCode') : t('subscriptionManageDevices')}</AlertDialogTitle>
          <AlertDialogDescription>{pending?.kind === 'batch' ? `${pending.uuids.length} ${t('subscriptions')}: ${batchLabels[pending.action]}. ${t('subscriptionBulkWarning', { defaultValue: 'Commercial access remains controlled by VPN Core.' })}` : pending?.kind === 'rotate' ? t('subscriptionRotateWarning') : t('subscriptionDeviceWarning')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{t('cancel')}</AlertDialogCancel><AlertDialogAction onClick={confirm}>{t('confirm')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
