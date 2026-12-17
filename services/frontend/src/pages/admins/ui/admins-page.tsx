import { useState } from 'react'
import { Plus } from 'lucide-react'
import PageHeader from '@/shared/ui/page-header'
import { Separator } from '@/shared/ui/separator'
import { AdminsStatistics, type AdministratorCounts } from '@/entities/administrator'
import { AdminModal, useAdminManagement } from '@/features/admins'
import { useCommandCreate } from '@/shared/lib/use-command-create'
import { AdminsTable } from '@/widgets/admins-table'

export default function AdminsPage() {
  const { canCreateAdmins, canUpdateAdmins, editingAdmin, isDialogOpen, form, handleDelete, handleToggleStatus, handleEdit, resetUsage, handleCreateAdmin, handleDialogChange } = useAdminManagement()
  const [adminCounts, setAdminCounts] = useState<AdministratorCounts | null>(null)

  useCommandCreate('admin', handleCreateAdmin)

  return (
    <div className="flex w-full flex-col items-start gap-2">
      <div className="w-full transform-gpu">
        <PageHeader
          title="admins.title"
          description="admins.description"
          buttonIcon={Plus}
          buttonText={canCreateAdmins ? 'admins.createAdmin' : undefined}
          onButtonClick={canCreateAdmins ? handleCreateAdmin : undefined}
        />
        <Separator />
      </div>

      <div className="w-full px-4 pt-2">
        <div className="transform-gpu">
          <AdminsStatistics counts={adminCounts} />
        </div>

        <div className="transform-gpu">
          <AdminsTable onEdit={handleEdit} onDelete={handleDelete} onToggleStatus={handleToggleStatus} onResetUsage={resetUsage} onTotalAdminsChange={setAdminCounts} />
        </div>

        {(canCreateAdmins || canUpdateAdmins) && (
          <AdminModal
            isDialogOpen={isDialogOpen}
            onOpenChange={handleDialogChange}
            form={form}
            editingAdmin={!!editingAdmin}
            editingAdminId={editingAdmin?.id}
          />
        )}
      </div>
    </div>
  )
}
