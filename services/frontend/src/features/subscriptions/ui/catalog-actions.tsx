import { useTranslation } from 'react-i18next'
import { Copy, Fingerprint, KeyRound } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import type { Subscription } from '@/entities/subscription'
import type { SubscriptionCatalogModel } from '../model/use-subscription-catalog'

type Bulk = SubscriptionCatalogModel['bulk']
type Actions = SubscriptionCatalogModel['actions']

export function SubscriptionBulkActions({ bulk }: { bulk: Bulk }) {
  const { t } = useTranslation()
  const { selected, togglePage, requestBatch, isPending, allowed } = bulk
  const disabled = !selected.uuids.length || isPending
  const buttons = [
    { action: 'disable', label: t('bulk.disable', { defaultValue: 'Disable VPN' }) },
    { action: 'enable', label: t('bulk.enable', { defaultValue: 'Enable VPN' }) },
    { action: 'reset_usage', label: t('bulk.resetUsage', { defaultValue: 'Reset usage' }) },
    { action: 'reissue', label: t('subscriptionRotateCode', { defaultValue: 'Reissue VPN keys' }) },
  ] as const

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3">
      <span className="text-muted-foreground text-sm">{t('bulk.selectedCount', { count: selected.uuids.length, defaultValue: '{{count}} selected' })}</span>
      <Button type="button" variant="outline" size="sm" disabled={isPending} onClick={togglePage}>
        {selected.pageSelected ? t('deselectAll') : t('subscriptionSelectPage', { defaultValue: 'Select page' })}
      </Button>
      {buttons.map(({ action, label }) => allowed(action) ? (
        <Button key={action} type="button" variant="outline" size="sm" disabled={disabled} onClick={() => requestBatch(action)}>
          {label}
        </Button>
      ) : null)}
      {selected.hasManaged ? <span className="text-muted-foreground text-xs">{t('subscriptionCoreOwnedPolicy', { defaultValue: 'Technical policy and usage of Core-managed subscriptions are controlled in VPN Core' })}</span> : null}
      {allowed('delete') ? (
        <Button type="button" variant="destructive" size="sm" disabled={disabled} onClick={() => requestBatch('delete')}>
          {t('delete', { defaultValue: 'Delete' })}
        </Button>
      ) : null}
    </div>
  )
}

export function SubscriptionCheckbox({ uuid, bulk }: { uuid: string; bulk: Bulk }) {
  const { t } = useTranslation()
  if (!bulk.canBulk) return null
  return (
    <Checkbox
      checked={!!bulk.selected.visible[uuid]}
      onCheckedChange={checked => bulk.toggleSelection(uuid, checked === true)}
      aria-label={`${t('subscriptions')} ${uuid}`}
    />
  )
}

export function CopySubscriptionUuid({ uuid, onCopy }: { uuid: string; onCopy: Actions['copyUuid'] }) {
  const { t } = useTranslation()
  return (
    <Button aria-label={t('subscriptionCopyUuid')} size="icon" variant="ghost" className="shrink-0" onClick={() => void onCopy(uuid)}>
      <Copy className="size-4" />
    </Button>
  )
}

export function SubscriptionActions({ item, actions }: { item: Subscription; actions: Actions }) {
  const { t } = useTranslation()
  const { canReadDevices, setDeviceSubscription, copyLink, copying, canUpdate, setPending } = actions
  return (
    <>
      {canReadDevices ? <Button type="button" variant="outline" size="sm" onClick={() => setDeviceSubscription(item)}>
        <Fingerprint className="mr-2 size-4" />{t('subscriptionManageDevices')}
      </Button> : null}
      <Button type="button" variant="outline" size="sm" onClick={() => void copyLink(item)} disabled={copying === item.uuid}>
        <Copy className="mr-2 size-4" />{t('subscriptionCopyLink')}
      </Button>
      {canUpdate ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setPending({ kind: 'rotate', subscription: item })}>
          <KeyRound className="mr-2 size-4" />{t('subscriptionRotateCode')}
        </Button>
      ) : null}
    </>
  )
}
