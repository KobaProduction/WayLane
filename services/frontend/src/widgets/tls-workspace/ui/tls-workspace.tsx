import { hasPermission, isOwner, useAdmin } from '@/entities/administrator'
import { ACMEPanel } from '@/features/issue-tls-certificate'
import { DNSAccountsPanel } from '@/features/manage-dns-accounts'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/shared/ui/tabs'
import { Button } from '@/shared/ui/button'
import { useTlsWorkspace } from '../model/use-tls-workspace'
import { TlsCatalogTab } from './tls-catalog-tab'
import { TlsBindingTab } from './tls-binding-tab'
import { TlsWebhookTab } from './tls-webhook-tab'

export default function TlsWorkspace() {
  const { admin } = useAdmin()
  const owner = isOwner(admin)
  const permissions = { create: hasPermission(admin, 'cores', 'create'), update: hasPermission(admin, 'cores', 'update'), delete: hasPermission(admin, 'cores', 'delete') }
  const state = useTlsWorkspace()
  const { tab: requestedTab, acmeOpened, error, loading, loaded, load, notice, selectTab } = state
  const allowedTab = (next: string) => next === 'acme' || next === 'dns-accounts' ? owner : next !== 'webhook' || permissions.update
  const tab = allowedTab(requestedTab) ? requestedTab : 'catalog'
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 p-4 pb-12 md:p-8">
      <div>
        <h1 className="text-2xl font-semibold">TLS-сертификаты</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Общий каталог сертификатов для VPN-ядер. Привязки Xray доступны здесь; BlazeCore использует сертификат из этого каталога в настройках своего профиля.
        </p>
      </div>

      {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive p-3 text-sm text-destructive">
        <span>{error}</span>
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void load().catch(() => {})}>Повторить загрузку</Button>
      </div>}
      {loading && !loaded && <p role="status" className="text-sm text-muted-foreground">Загрузка каталога TLS…</p>}
      {notice && <div role="status" className="rounded-md border p-3 text-sm">{notice}</div>}

      <Tabs value={tab} onValueChange={next => { if (allowedTab(next)) selectTab(next) }} className="space-y-4">
        <TabsList className="h-auto w-full flex-wrap justify-start gap-1 sm:w-fit" aria-label="Разделы TLS">
          <TabsTrigger value="catalog" className="min-h-10 flex-1 sm:flex-none">Каталог</TabsTrigger>
          {owner && <TabsTrigger value="dns-accounts" className="min-h-10 flex-1 sm:flex-none">DNS-аккаунты</TabsTrigger>}
          {owner && <TabsTrigger value="acme" className="min-h-10 flex-1 sm:flex-none">ACME</TabsTrigger>}
          <TabsTrigger value="bindings" className="min-h-10 flex-1 sm:flex-none">Привязки Node</TabsTrigger>
          {permissions.update && <TabsTrigger value="webhook" className="min-h-10 flex-1 sm:flex-none">Webhook</TabsTrigger>}
        </TabsList>
        <TlsCatalogTab {...{ state, permissions }} />
        {owner && <TabsContent value="dns-accounts" className="space-y-4">
          {tab === 'dns-accounts' && <DNSAccountsPanel onOrders={() => selectTab('acme')} />}
        </TabsContent>}
        {owner && <TabsContent value="acme" forceMount={acmeOpened ? true : undefined} className="space-y-4 data-[state=inactive]:hidden">
          <ACMEPanel active={tab === 'acme'} onAccounts={() => selectTab('dns-accounts')} />
        </TabsContent>}
        <TlsBindingTab state={state} canUpdate={permissions.update} />
        {permissions.update && <TlsWebhookTab state={state} />}
      </Tabs>
    </div>
  )
}
