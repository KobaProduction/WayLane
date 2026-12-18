import PageHeader from '@/shared/ui/page-header'
import { Separator } from '@/shared/ui/separator'
import { Plus } from 'lucide-react'
import { GroupsCatalog } from '@/widgets/groups-catalog'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'
import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useCommandCreate } from '@/shared/lib/use-command-create'
import { consumeGroupCreateIntent } from '../model/group-create-intent'

export default function GroupsPage() {
  const { admin } = useAdmin()
  const canCreateGroups = hasPermission(admin, 'groups', 'create')
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [query, setQuery] = useSearchParams()
  const handleCreateGroup = useCallback(() => {
    if (!canCreateGroups) return
    setIsDialogOpen(true)
  }, [canCreateGroups])

  useEffect(() => {
    const remainder = consumeGroupCreateIntent(query, canCreateGroups)
    if (!remainder) return
    handleCreateGroup()
    setQuery(remainder, { replace: true })
  }, [query, setQuery, canCreateGroups, handleCreateGroup])
  useCommandCreate('group', handleCreateGroup)

  return (
    <div className="flex w-full flex-col items-start gap-2">
      <div className="w-full transform-gpu">
        <PageHeader
          title="groups"
          description="groupCatalog.management"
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
