import type { CoreConfigFormValues } from '@/entities/core-config'
import type { UseFormReturn } from 'react-hook-form'

export type CoreForm = UseFormReturn<CoreConfigFormValues>
export type ShowCoreResult = (kind: string, value: any) => void
export interface ValidationResult {
  isValid: boolean
  error?: string
}

export interface CoreConfigModalProps {
  isDialogOpen: boolean
  onOpenChange: (open: boolean) => void
  form: CoreForm
  editingCore: boolean
  editingCoreId?: number
  saveBlockedReason?: string
  onRetry?: () => void
  isRetrying?: boolean
}
