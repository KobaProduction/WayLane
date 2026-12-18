import PageHeader from '@/shared/ui/page-header'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Button } from '@/shared/ui/button'
import { HostsList as MainSection } from '@/widgets/hosts'
import { Separator } from '@/shared/ui/separator'
import { BaseHost, getGetHostsQueryKey, getHosts } from '@/shared/api/generated'
import { useAdmin, hasPermission } from '@/entities/administrator'
import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useCommandCreate } from '@/shared/lib/use-command-create'
import { useHostSubmission } from '@/features/manage-host'

export default function HostsPage() {
  const { t } = useTranslation()
  const { admin } = useAdmin()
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

  const onAddHost = (open: boolean) => {
    setIsDialogOpen(open)
  }

  return (
    <div className="flex w-full flex-col items-start gap-2 pb-8">
      <div className="w-full transform-gpu">
        <PageHeader
          title="hosts"
          description="manageHosts"
          buttonIcon={canCreateHosts && !isError ? Plus : undefined}
          buttonText={canCreateHosts && !isError ? 'hostsDialog.addHost' : undefined}
          onButtonClick={canCreateHosts && !isError ? handleCreateClick : undefined}
        />
        <Separator />
      </div>

      <div className="w-full p-4">
        {isError ? <div role="alert" className="space-y-2">
          <p>{t('hostBalancer.hostsFailed')}</p>
          <Button type="button" size="sm" variant="outline" disabled={isFetching} onClick={() => void refetch()}>
            {t('subscriptionOperator.refresh')}
          </Button>
        </div> : <MainSection
          data={data}
          isDialogOpen={isDialogOpen}
          onDialogOpenChange={handleDialogOpen}
          onAddHost={onAddHost}
          onSubmit={handleSubmit}
          editingHost={editingHost}
          setEditingHost={setEditingHost}
          onRefresh={refetch}
          isRefreshing={isFetching}
          canCreate={canCreateHosts}
          canUpdate={canUpdateHosts}
        />}
        <nav className="mt-4 border-t pt-3 text-sm">
          <Link className="underline underline-offset-2" to="/subscriptions/hosts/balancers">{t('hostBalancer.title')}</Link>
        </nav>
      </div>
    </div>
  )
}
