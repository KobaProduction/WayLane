import { useState } from 'react'
import { Plus } from 'lucide-react'

import PageHeader from '@/shared/ui/page-header'
import { useDialogOpener } from '@/shared/lib/use-dialog-opener'
import { Separator } from '@/shared/ui/separator'
import { AdminRolesList } from '@/widgets/admin-roles-list'

export default function AdminRolesPage() {
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const opener = useDialogOpener()
  const onDialogChange = (open: boolean, source?: HTMLElement | null) => {
    if (open) opener.capture(source)
    setIsDialogOpen(open)
  }

  return (
    <div className="flex w-full flex-col items-start gap-2">
      <div className="w-full transform-gpu">
        <PageHeader title="adminRoles.title" description="adminRoles.description" buttonIcon={Plus} buttonText="adminRoles.createRole" onButtonClick={() => onDialogChange(true)} />
        <Separator />
      </div>

      <div className="w-full p-4">
        <div className="transform-gpu">
          <AdminRolesList isDialogOpen={isDialogOpen} onOpenChange={onDialogChange} restoreFocus={opener.restore} />
        </div>
      </div>
    </div>
  )
}
