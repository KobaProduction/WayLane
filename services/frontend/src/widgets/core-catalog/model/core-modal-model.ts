import { numericCoreRevision, type CoreConfigFormValues } from '@/entities/core-config'
import type { CoreResponse } from '@/shared/api/generated'
import type { UseFormReturn } from 'react-hook-form'

export type CoreModalTarget = { id: number; revision: number | null }

export function catalogModalSaveBlock(target: CoreModalTarget | null, ready: boolean, cores: readonly CoreResponse[]) {
  if (!target) return undefined
  if (!ready) return 'nodes.infrastructure.configurationLoadError'
  const current = cores.find(core => core.id === target.id)
  if (!current) return 'nodes.infrastructure.configurationMissing'
  const revision = numericCoreRevision(current)
  if (target.revision === null || revision === null) return 'coreEditor.session.revisionUnavailable'
  return target.revision === revision ? undefined : 'coreEditor.session.serverChanged'
}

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
  editingCoreRevision?: number | null
  saveBlockedReason?: string
  onRetry?: () => void
  isRetrying?: boolean
}
