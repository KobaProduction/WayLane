import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { ArrowLeft } from 'lucide-react'
import { isOwner, useAdmin } from '@/entities/administrator'
import { ACMEPanel } from '@/features/issue-tls-certificate'
import { DNSAccountsPanel } from '@/features/manage-dns-accounts'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/shared/ui/tabs'
import { Button } from '@/shared/ui/button'
import { TlsWebhookTab } from './tls-webhook-tab'
import { TlsStatus } from './tls-status'
import { useTlsWorkspace } from '../model/use-tls-workspace'

function WebhookSettings() {
  const state = useTlsWorkspace()
  return <>
    <TlsStatus state={state} />
    <TlsWebhookTab state={state} />
  </>
}

export function TlsSettings() {
  const { admin } = useAdmin()
  const owner = isOwner(admin)
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const requested = params.get('tab')
  const tab = !owner || requested === 'webhook' ? 'webhook' : requested === 'renewals' ? 'renewals' : 'dns-accounts'
  function selectTab(value: string) {
    const next = new URLSearchParams(params)
    next.set('tab', value)
    setParams(next)
  }
  const preset = params.get('preset')
  const catalog = '/tls-presets' + (preset ? '?preset=' + encodeURIComponent(preset) : '')
  return <Tabs value={tab} onValueChange={selectTab} className="space-y-4 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      {owner && <TabsList className="h-auto flex-wrap" aria-label={t('coreConfigurations.settings')}>
        <TabsTrigger value="dns-accounts">{t('coreConfigurations.accounts')}</TabsTrigger>
        <TabsTrigger value="renewals">{t('coreConfigurations.renewals')}</TabsTrigger>
        <TabsTrigger value="webhook">Webhook</TabsTrigger>
      </TabsList>}
      <Button asChild size="sm" variant="outline">
        <Link to={catalog}><ArrowLeft className="size-4 rtl:rotate-180" />{t('coreConfigurations.tlsCatalogLink')}</Link>
      </Button>
    </div>
    {owner && tab === 'dns-accounts' && <TabsContent value="dns-accounts">
      <DNSAccountsPanel onOrders={() => navigate('/tls-presets?tab=acme')} />
    </TabsContent>}
    {owner && tab === 'renewals' && <TabsContent value="renewals">
      <ACMEPanel active mode="renewals" />
    </TabsContent>}
    {tab === 'webhook' && <WebhookSettings />}
  </Tabs>
}
