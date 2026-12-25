import PageHeader from '@/shared/ui/page-header'
import { useTranslation } from 'react-i18next'
import { useMatch, useNavigate } from 'react-router'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { HostBalancerPanel } from '@/features/manage-host-balancer'
import { Button } from '@/shared/ui/button'
import { HostsList } from '@/widgets/hosts'
import { Separator } from '@/shared/ui/separator'
import { BaseHost, getGetHostsQueryKey, getHosts } from '@/shared/api/generated'
import { useAdmin, hasPermission } from '@/entities/administrator'
import { useQuery } from '@tanstack/react-query'
import { Plus, Network, Server } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useCommandCreate } from '@/shared/lib/use-command-create'
import { useHostSubmission } from '@/features/manage-host'

export default function HostsPage() {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const navigate = useNavigate()
  const balancing = !!useMatch('/subscriptions/hosts/balancers')
  const addLabel = balancing ? 'hostBalancer.add' : 'hostsDialog.addHost'
  const canCreateHosts = hasPermission(admin, 'hosts', 'create')
  const canUpdateHosts = hasPermission(admin, 'hosts', 'update')
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [editingHost, setEditingHost] = useState<BaseHost | null>(null)
  const { data, refetch, isFetching, isError } = useQuery({
    queryKey: getGetHostsQueryKey(),
    queryFn: () => getHosts(),
  })
  const handleSubmit = useHostSubmission({ editingHost, data, canCreateHosts, canUpdateHosts })

  const handleDialogOpen = (open: boolean) => {
    setIsDialogOpen(open)
    if (!open) {
      setEditingHost(null)
    }
  }

  const handleCreateClick = useCallback(() => {
    if (!canCreateHosts) return
    setEditingHost(null)
    setIsDialogOpen(true)
  }, [canCreateHosts])

  useCommandCreate('host', handleCreateClick)

  return (
    <div className="flex w-full flex-col items-start gap-2 pb-8">
      <div className="w-full transform-gpu">
        <PageHeader
          title="hosts"
          description="manageHosts"
          buttonIcon={canCreateHosts && !isError ? Plus : undefined}
          buttonText={canCreateHosts && !isError ? addLabel : undefined}
          onButtonClick={canCreateHosts && !isError ? handleCreateClick : undefined}
        />
        <Separator />
      </div>

      <Tabs value={balancing ? 'balancers' : 'classic'} className="w-full p-4"
        onValueChange={tab => {
          handleDialogOpen(false)
          navigate(tab === 'classic' ? '/subscriptions/hosts' : '/subscriptions/hosts/balancers', { replace: true })
        }}>
        <TabsList className="mb-3 flex w-full sm:w-fit" aria-label={t('hosts')}>
          <TabsTrigger className="flex-1 gap-2 px-2 sm:px-4" value="classic">
            <Server className="hidden size-4 sm:block" />{t('hostBalancer.classic')}
          </TabsTrigger>
          <TabsTrigger className="flex-1 gap-2 px-2 sm:px-4" value="balancers">
            <Network className="hidden size-4 sm:block" />{t('hostBalancer.title')}
          </TabsTrigger>
        </TabsList>
        {isError ? <div role="alert" className="space-y-2">
          <p>{t('hostBalancer.hostsFailed')}</p>
          <Button type="button" size="sm" variant="outline" disabled={isFetching} onClick={() => void refetch()}>
            {t('subscriptionOperator.refresh')}
          </Button>
        </div> : <>
        <TabsContent value="classic"><HostsList
          data={data}
          isDialogOpen={isDialogOpen}
          onAddHost={handleDialogOpen}
          onSubmit={handleSubmit}
          editingHost={editingHost}
          setEditingHost={setEditingHost}
          onRefresh={refetch}
          isRefreshing={isFetching}
          canCreate={canCreateHosts}
          canUpdate={canUpdateHosts}
        /></TabsContent>
        <TabsContent value="balancers">
          {data ? <HostBalancerPanel hosts={data} canCreate={canCreateHosts} canUpdate={canUpdateHosts}
            creating={isDialogOpen} onClose={() => handleDialogOpen(false)} /> : <p role="status">{t('loading')}</p>}
        </TabsContent>
        </>}
      </Tabs>
    </div>
  )
}
