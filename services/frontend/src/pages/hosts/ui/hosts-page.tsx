import PageHeader from '@/shared/ui/page-header'
import { HostBalancerPanel } from '@/features/manage-host-balancer'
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
  const { admin } = useAdmin()
  const canCreateHosts = hasPermission(admin, 'hosts', 'create')
  const canUpdateHosts = hasPermission(admin, 'hosts', 'update')
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [editingHost, setEditingHost] = useState<BaseHost | null>(null)
  const { data, refetch, isFetching } = useQuery({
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
          buttonIcon={canCreateHosts ? Plus : undefined}
          buttonText={canCreateHosts ? 'hostsDialog.addHost' : undefined}
          onButtonClick={canCreateHosts ? handleCreateClick : undefined}
        />
        <Separator />
      </div>

      <div className="w-full px-4 pt-4">
        <HostBalancerPanel hosts={data ?? []} canCreate={canCreateHosts} canUpdate={canUpdateHosts} />
      </div>

      <div className="w-full p-4">
        <MainSection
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
        />
      </div>
    </div>
  )
}
