import { type Subscription } from '@/entities/subscription'
import { Copy, Fingerprint, KeyRound, Link2 } from 'lucide-react'
import { detailActionOptions, type ProductSubscriptionsModel } from '@/features/subscriptions'
import { Button } from '@/shared/ui/button'

type Props = { item: Subscription; model: ProductSubscriptionsModel }

function DetailReadActions({ item, model }: Props) {
  const { t, rights, devices, openLinks, copyLink, copying } = model
  return <>
    {rights.canReadDevices && <Button type="button" size="sm" variant="outline" onClick={() => devices.setDeviceSubscription(item)}>
      <Fingerprint aria-hidden="true" />{t('subscriptionManageDevices')}
    </Button>}
    <Button type="button" size="sm" variant="outline" onClick={event => openLinks(item.uuid, event.currentTarget)}>
      <Link2 aria-hidden="true" />{t('subscriptionLinks.title')}
    </Button>
    <Button type="button" size="sm" variant="outline" disabled={copying === item.uuid} onClick={() => void copyLink(item)}>
      <Copy aria-hidden="true" />{t('subscriptionCopyLink')}
    </Button>
  </>
}

export function SubscriptionDetailActions({ item, model }: Props) {
  const { t, rights, setPending, detailMutationPending } = model
  return <section aria-label={t('subscriptionOperator.accessActions')} className="space-y-2 border-y py-3">
    <h3 className="text-sm font-semibold">{t('subscriptionOperator.accessActions')}</h3>
    <fieldset className="flex flex-wrap gap-2" disabled={detailMutationPending} aria-label={t('subscriptionOperator.accessActions')}>
      <DetailReadActions item={item} model={model} />
      {rights.canUpdate && <Button type="button" size="sm" variant="outline" onClick={() => setPending({ kind: 'rotate', subscription: item })}>
        <KeyRound aria-hidden="true" />{t('subscriptionRotateCode')}
      </Button>}
      {detailActionOptions(item, rights).map(action => <Button key={action} type="button" size="sm" variant="outline"
        onClick={() => setPending({ kind: 'single', uuid: item.uuid, action })}>
        {t('subscriptionOperator.actions.' + (action === 'reset_usage' ? 'resetUsage' : action))}
      </Button>)}
    </fieldset>
  </section>
}