import type { HostFormValues } from '@/entities/host'
import type { UseFormReturn } from 'react-hook-form'

export type HostEditorForm = UseFormReturn<HostFormValues>

export interface HostModalProps {
  isDialogOpen: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (data: HostFormValues) => Promise<{ status: number }>
  editingHost?: boolean
  form: HostEditorForm
  inboundDetails?: Array<{ tag: string; protocol: string }>
  isLoadingInbounds?: boolean
}

