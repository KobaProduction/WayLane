import { type Subscription } from '@/entities/subscription'
import { useState } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import {
  detailActionOptions, subscriptionDetailRights, ResetSubscriptionDevicesButton, SubscriptionDevices, SubscriptionLinks,
  SubscriptionSettings, type ProductSubscriptionsModel,
} from '@/features/subscriptions'
import { Button } from '@/shared/ui/button'
import { Copy, Power, PowerOff, RefreshCw, RotateCcw } from 'lucide-react'

type Props = { item: Subscription; model: ProductSubscriptionsModel }

const optionIcons = { disable: PowerOff, enable: Power, reset_usage: RotateCcw, reissue: RefreshCw }
const actionStyle = 'h-auto min-h-9 justify-start gap-2 px-2 py-2 text-start whitespace-normal [&>svg]:size-4 [&>svg]:shrink-0'

function SubscriptionAccessActions({ item, model }: Props) {
  const { t, setPending } = model
  const rights = subscriptionDetailRights(item)
  const options = detailActionOptions(item, rights)
  const canResetDevices = rights.canReadDevices && rights.canManageDevices
  if (!options.length && !canResetDevices) return null
  return <div role="group" aria-label={t('subscriptionOperator.accessActions')} className="grid gap-2 sm:grid-cols-2">
    {options.map(action => {
      const Icon = optionIcons[action]
      return <Button key={action} type="button" variant="outline" size="sm" className={actionStyle}
        onClick={() => setPending({ kind: 'single', uuid: item.uuid, action })}>
        <Icon aria-hidden="true" />{t('subscriptionOperator.actions.' + (action === 'reset_usage' ? 'resetUsage' : action))}
      </Button>
    })}
    {canResetDevices && <ResetSubscriptionDevicesButton item={item} onAction={setPending}
      className={actionStyle} disabled={item.device_count === 0} />}
  </div>
}

function CopyLink({ item, model }: Props) {
  const { t, copyLink, copying } = model
  return <Button type="button" variant="outline" size="sm" className="gap-2 max-sm:w-full" disabled={copying === item.uuid} onClick={() => void copyLink(item)}>
    <Copy aria-hidden="true" className="size-4" />{t('subscriptionActions.copy')}
  </Button>
}

type PanelsProps = Props & { saving: boolean; close: () => void }

function useDetailTabs() {
  const [tab, setTab] = useState('general')
  const [linksOpened, setLinksOpened] = useState(false)
  const select = (value: string) => {
    if (value === 'links') setLinksOpened(true)
    setTab(value)
  }
  return { tab, select, linksOpened }
}

function DetailTabs({ model, busy, showDevices }: Pick<Props, 'model'> & { busy: boolean; showDevices: boolean }) {
  const { t } = model
  return <TabsList className="h-auto w-full flex-wrap [&>button]:max-sm:px-1 [&>button]:max-sm:text-xs" aria-label={t('subscriptionOperator.detailsTitle')}>
    <TabsTrigger className="flex-1 px-2" disabled={busy} value="general">{t('general')}</TabsTrigger>
    <TabsTrigger className="flex-1 px-2" disabled={busy} value="groups">{t('groups')}</TabsTrigger>
    <TabsTrigger className="flex-1 px-2" disabled={busy} value="links">{t('subscriptionActions.links')}</TabsTrigger>
    {showDevices && <TabsTrigger className="flex-1 px-2" disabled={busy} value="devices">{t('subscriptionManageDevices')}</TabsTrigger>}
  </TabsList>
}

export function SubscriptionDetailPanels({ item, model, saving, close }: PanelsProps) {
  const { tab, select, linksOpened } = useDetailTabs()
  const rights = subscriptionDetailRights(item)
  const { setPending, detailMutationPending, deviceMutationPending } = model
  const busy = saving || detailMutationPending || deviceMutationPending
  return <Tabs value={tab === 'devices' && !rights.canReadDevices ? 'general' : tab} onValueChange={select} activationMode="manual">
    <DetailTabs model={model} busy={busy} showDevices={rights.canReadDevices} />
    <SubscriptionSettings item={item} close={close} busy={busy}
      copyLink={<CopyLink item={item} model={model} />}
      actions={<SubscriptionAccessActions item={item} model={model} />} />
    <TabsContent value="links" forceMount className="mt-4 data-[state=inactive]:hidden">
      {linksOpened && <SubscriptionLinks uuid={item.uuid} editable={rights.canUpdate} />}
    </TabsContent>
    {rights.canReadDevices && <TabsContent value="devices" className="mt-4">
      <fieldset disabled={busy}><SubscriptionDevices item={item} canManage={rights.canManageDevices} onAction={setPending} /></fieldset>
    </TabsContent>}
  </Tabs>
}
