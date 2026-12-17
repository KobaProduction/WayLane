import type { UseFormReturn } from 'react-hook-form'
import type { AdminFormValuesInput } from './admin-form'

export interface AdminModalProps {
  isDialogOpen: boolean
  onOpenChange: (open: boolean) => void
  editingAdmin?: boolean
  editingAdminId?: number | null
  form: UseFormReturn<AdminFormValuesInput>
}
