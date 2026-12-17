import PageHeader from '@/shared/ui/page-header'
import { Separator } from '@/shared/ui/separator'
import { Plus } from 'lucide-react'
import { GroupsCatalog } from '@/widgets/groups-catalog'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'
import { useCallback, useState } from 'react'
import { useCommandCreate } from '@/shared/lib/use-command-create'

export default function GroupsPage() {
  const { admin } = useAdmin()
  const canCreateGroups = hasPermission(admin, 'groups', 'create')
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const handleCreateGroup = useCallback(() => {
    if (!canCreateGroups) return
    setIsDialogOpen(true)
  }, [canCreateGroups])

  useCommandCreate('group', handleCreateGroup)

  return (
    <div className="flex w-full flex-col items-start gap-2">
      <div className="w-full transform-gpu">
        <PageHeader
          title="groups"
          description="manageGroups"
          buttonIcon={canCreateGroups ? Plus : undefined}
          buttonText={canCreateGroups ? 'createGroup' : undefined}
          onButtonClick={canCreateGroups ? handleCreateGroup : undefined}
        />
        <Separator />
      </div>

      <div className="w-full p-4">
        <div className="transform-gpu">
          <GroupsCatalog isDialogOpen={isDialogOpen} onOpenChange={setIsDialogOpen} />
        </div>
      </div>
    </div>
  )
}
