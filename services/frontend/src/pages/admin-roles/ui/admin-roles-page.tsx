import { useState } from 'react'
import { Plus } from 'lucide-react'

import PageHeader from '@/shared/ui/page-header'
import { Separator } from '@/shared/ui/separator'
import { AdminRolesList } from '@/widgets/admin-roles-list'

export default function AdminRolesPage() {
  const [isDialogOpen, setIsDialogOpen] = useState(false)

  return (
    <div className="flex w-full flex-col items-start gap-2">
      <div className="w-full transform-gpu">
        <PageHeader title="adminRoles.title" description="adminRoles.description" buttonIcon={Plus} buttonText="adminRoles.createRole" onButtonClick={() => setIsDialogOpen(true)} />
        <Separator />
      </div>

      <div className="w-full p-4">
        <div className="transform-gpu">
          <AdminRolesList isDialogOpen={isDialogOpen} onOpenChange={setIsDialogOpen} />
        </div>
      </div>
    </div>
  )
}
