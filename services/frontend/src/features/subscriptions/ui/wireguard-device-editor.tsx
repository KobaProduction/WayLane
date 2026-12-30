import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { CopyButton } from '@/shared/ui/copy-button'
import { Input } from '@/shared/ui/input'
import { Switch } from '@/shared/ui/switch'
import { PRODUCT_SUBSCRIPTION_DEVICES, updateDevicePeer } from '../api/product-subscriptions'
import type { ProductDevice } from '../model/product-subscriptions'

type Settings = NonNullable<ProductDevice['wireguard_snapshot']>
type Props = { uuid: string; device: ProductDevice; settings: Settings }
type Field = 'peer_endpoint' | 'peer_keepalive' | 'dns' | 'client_routes' | 'remote_endpoint' | 'keepalive' | 'mtu'

function clientSettings(settings: Settings, address: string) {
  return [
    '[Interface]', `Address = ${address}`, settings.dns && `DNS = ${settings.dns}`, `MTU = ${settings.mtu}`,
    '[Peer]', settings.remote_endpoint && `Endpoint = ${settings.remote_endpoint}`,
    settings.client_routes && `AllowedIPs = ${settings.client_routes}`, `PersistentKeepalive = ${settings.keepalive}`,
  ].filter(Boolean).join('\n')
}

export function WireGuardDeviceEditor({ uuid, device, settings }: Props) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const [enabled, setEnabled] = useState(settings.enabled)
  const [address = '', ...networks] = device.wireguard_addresses ?? []
  const write = useMutation({
    mutationFn: (form: FormData) => {
      const field = (name: string) => String(form.get(name) ?? '').trim()
      return updateDevicePeer(uuid, device.hwid, {
        revision: settings.revision, enabled,
        routes: [field('address'), ...field('networks').split(/[,\s]+/).filter(Boolean)],
        peer_endpoint: field('peer_endpoint'), peer_keepalive: Number(field('peer_keepalive')),
        remote_endpoint: field('remote_endpoint'), client_routes: field('client_routes'),
        keepalive: Number(field('keepalive')), dns: field('dns'), mtu: Number(field('mtu')),
      })
    },
    onSuccess: () => cache.invalidateQueries({ queryKey: [...PRODUCT_SUBSCRIPTION_DEVICES, uuid] }),
  })
  const input = (key: Field, label: string) => {
    const numeric = typeof settings[key] === 'number'
    return <label className="grid gap-1">{label}
      <Input name={key} dir="ltr" defaultValue={settings[key]} type={numeric ? 'number' : 'text'}
        required={numeric} min={key === 'mtu' ? 576 : 0} max={numeric ? 65535 : undefined} />
    </label>
  }
  return <details className="pt-1 text-xs">
    <summary className="cursor-pointer font-medium text-primary">{t('peerTraffic.settings')}</summary>
    <form className="mt-3 space-y-3" onSubmit={event => {
      event.preventDefault()
      event.stopPropagation()
      if (!write.isPending) write.mutate(new FormData(event.currentTarget))
    }}>
      <fieldset disabled={write.isPending} className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-2 font-medium">{t('peerTraffic.node')}</legend>
        <label className="col-span-full flex items-center gap-2">
          <Switch checked={enabled} onCheckedChange={setEnabled} />{t('peerTraffic.enabled')}
        </label>
        <label className="grid gap-1">{t('peerTraffic.address')}
          <Input name="address" dir="ltr" required defaultValue={address} />
        </label>
        <label className="grid gap-1">{t('peerTraffic.networks')}
          <Input name="networks" dir="ltr" defaultValue={networks.join(', ')} />
        </label>
        {input('peer_endpoint', 'Endpoint')}
        {input('peer_keepalive', 'PersistentKeepalive')}
      </fieldset>
      <fieldset disabled={write.isPending} className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-2 font-medium">{t('peerTraffic.client')}</legend>
        {input('remote_endpoint', 'Endpoint')}
        {input('client_routes', 'AllowedIPs')}
        {input('dns', 'DNS')}
        {input('mtu', 'MTU')}
        {input('keepalive', 'PersistentKeepalive')}
      </fieldset>
      <p className="text-muted-foreground">{t('peerTraffic.clientHint')}</p>
      {write.isError && <p role="alert" className="text-destructive">{t('peerTraffic.failed')}</p>}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">{t('peerTraffic.copy')}
          <CopyButton value={clientSettings(settings, address)} defaultMessage={t('copy')} copiedMessage={t('copied')} />
        </div>
        <Button size="sm" type="submit" disabled={write.isPending}>{t('save')}</Button>
      </div>
    </form>
  </details>
}
