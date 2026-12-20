import { useTranslation } from 'react-i18next'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router'
import { Settings } from 'lucide-react'
import { hasPermission, isOwner, useAdmin } from '@/entities/administrator'
import { ACMEPanel } from '@/features/issue-tls-certificate'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/shared/ui/tabs'
import { Button } from '@/shared/ui/button'
import { useTlsWorkspace } from '../model/use-tls-workspace'
import { TlsCatalogTab } from './tls-catalog-tab'
import { TlsStatus } from './tls-status'

export default function TlsWorkspace() {
  const { admin } = useAdmin()
  const [params] = useSearchParams()
  const permissions = {
    create: hasPermission(admin, 'cores', 'create'),
    update: hasPermission(admin, 'cores', 'update'),
    delete: hasPermission(admin, 'cores', 'delete'),
  }
  const tab = params.get('tab')
  const owner = isOwner(admin)
  if ((tab === 'dns-accounts' && owner) || (tab === 'webhook' && permissions.update)) {
    return <Navigate replace to={'/settings/tls?' + params} />
  }
  return <Certificates owner={owner} permissions={permissions} />
}

type Access = { owner: boolean; permissions: Record<'create' | 'update' | 'delete', boolean> }

function Certificates({ owner, permissions }: Access) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const state = useTlsWorkspace()
  const { tab: requested, acmeOpened, activeId, selectTab } = state
  const tab = (requested === 'acme' && owner) ? requested : 'catalog'
  const settings = '/settings/tls' + (activeId ? '?tab=webhook&preset=' + encodeURIComponent(activeId) : '')
  return <Tabs value={tab} onValueChange={selectTab} className="space-y-4 p-4 pb-12">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <TabsList className="h-auto flex-wrap" aria-label={t('nodes.tlsNav')}>
        <TabsTrigger value="catalog">{t('coreConfigurations.catalog')}</TabsTrigger>
        {owner && <TabsTrigger value="acme">{t('coreConfigurations.issue')}</TabsTrigger>}
      </TabsList>
      {permissions.update && <Button asChild size="sm" variant="outline">
        <Link to={settings}><Settings className="size-4" />{t('coreConfigurations.settings')}</Link>
      </Button>}
    </div>
    <TlsStatus state={state} />
    <TlsCatalogTab {...{ state, permissions }} />
    {owner && <TabsContent value="acme" forceMount={acmeOpened ? true : undefined} className="data-[state=inactive]:hidden">
      <ACMEPanel active={tab === 'acme'} mode="issue" onAccounts={() => navigate('/settings/tls?tab=dns-accounts')} />
    </TabsContent>}
  </Tabs>
}
