import type { NativeTemplateType } from '@/entities/core-config'
import type { BlazeEntryChange } from '../lib/blaze-document-draft'
import type { NativeRoutingGraph } from '../ui/blaze/routing-links'

export interface NativeTemplateEditorProps {
  configId: string
  revision: number
  canEdit: boolean
  issue?: { pointer: string } | null
  initialTemplate?: NativeTemplateType
  protectedSnapshot: { revision: number; text: string; document: string } | null
  protectedDraft: string
  draftGraph: NativeRoutingGraph | null
  onProtectedSnapshot: (revision: number, text: string, document: string) => void
  onProtectedDraftChange: (value: string) => void
  disableStaging: boolean
  onDirtyChange: (dirty: boolean) => void
  onStageEntryChange: (change: BlazeEntryChange) => Promise<boolean>
}
