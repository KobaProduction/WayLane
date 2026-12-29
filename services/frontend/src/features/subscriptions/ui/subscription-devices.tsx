import { useQuery } from '@tanstack/react-query'
import { MonitorX, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Subscription } from '@/entities/subscription'
import { TunnelTrafficAmounts } from '@/entities/usage-analytics'
import { Button } from '@/shared/ui/button'
import { CompactIdentifier } from '@/shared/ui/compact-identifier'
import { CopyButton } from '@/shared/ui/copy-button'
import { getProductSubscriptionDevices, PRODUCT_SUBSCRIPTION_DEVICES } from '../api/product-subscriptions'
import type { PendingSubscriptionAction, ProductDevice } from '../model/product-subscriptions'

type Props = {
  item: Subscription
  canManage: boolean
  onAction: (action: PendingSubscriptionAction) => void
}

type ResetProps = Pick<Props, 'item' | 'onAction'> & { className?: string; disabled?: boolean }

export function ResetSubscriptionDevicesButton({ item, onAction, className, disabled }: ResetProps) {
  const { t } = useTranslation()
  return <Button type="button" variant="outline" size="sm" className={className} disabled={disabled}
    onClick={() => onAction({ kind: 'devices-reset', subscription: item })}>
    <MonitorX aria-hidden="true" />{t('subscriptionResetDevices')}
  </Button>
}

export function SubscriptionDevices({ item, canManage, onAction }: Props) {
  const { t } = useTranslation()
  const query = useQuery({
    queryKey: [...PRODUCT_SUBSCRIPTION_DEVICES, item.uuid],
    queryFn: () => getProductSubscriptionDevices(item.uuid),
    gcTime: 0,
  })
  if (query.isPending) return <p role="status" className="text-muted-foreground text-sm">{t('loading')}</p>
  if (query.isError) return <p role="alert" className="text-destructive text-sm">{t('subscriptionRequestFailed')}</p>
  if (!query.data.devices.length) return <p className="text-muted-foreground text-sm">{t('subscriptionNoDevices')}</p>
  return <div className="space-y-3">
    {query.data.devices.map(device => <DeviceRow key={device.hwid} device={device} remove={canManage
      ? () => onAction({ kind: 'device-delete', subscription: item, hwid: device.hwid }) : undefined} />)}
    {canManage && <div className="flex justify-end">
      <ResetSubscriptionDevicesButton item={item} onAction={onAction} className="text-destructive" />
    </div>}
  </div>
}

function DeviceRow({ device, remove }: { device: ProductDevice; remove?: () => void }) {
  const { t } = useTranslation()
  return <div className="flex items-start justify-between gap-3 rounded-lg border p-3">
    <div className="min-w-0 space-y-1 text-sm">
      <div className="font-medium break-words">{device.device_model || device.device_os || t('subscriptionUnknownDevice')}</div>
      <p className="text-muted-foreground break-all font-mono text-xs"><CompactIdentifier value={device.hwid} /></p>
      {!!device.wireguard_addresses?.length && <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground">WireGuard / AmneziaWG</span>
        {device.wireguard_addresses.map(address => <code key={address} className="bg-muted rounded px-1.5 py-0.5 break-all">{address}</code>)}
      </div>}
      {device.wireguard_public_key && <div className="flex items-center gap-1 text-xs">
        <span className="text-muted-foreground shrink-0">{t('subscriptionDevicePublicKey')}</span>
        <code dir="ltr" className="truncate select-all">{device.wireguard_public_key}</code>
        <CopyButton className="size-6" value={device.wireguard_public_key} defaultMessage={t('copy')} copiedMessage={t('copied')} />
      </div>}
      <p className="text-muted-foreground text-xs">{device.device_os} {device.os_version}</p>
      {device.tunnel_traffic && <div className="space-y-1 pt-2">
        <p className="text-xs text-muted-foreground">{t('peerTraffic.history', { peers: device.tunnel_traffic.peers })}</p>
        <TunnelTrafficAmounts {...device.tunnel_traffic} />
      </div>}
    </div>
    {remove && <Button type="button" size="icon-md" variant="ghost" aria-label={t('subscriptionDeleteDevice')} onClick={remove}>
      <Trash2 aria-hidden="true" />
    </Button>}
  </div>
}
