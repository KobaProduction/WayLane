import { $fetch } from '@/shared/api/http'
import { editorHistoryUrl, type CoreEditorArchivedDraft, type CoreEditorHistoryTarget } from '../model/core-editor-history'

export type CoreEditorVersion = { revision: number; created_at: string }

export interface CoreEditorHistoryReader {
  list(target: CoreEditorHistoryTarget): Promise<CoreEditorVersion[]>
  draft(target: CoreEditorHistoryTarget, revision: number): Promise<CoreEditorArchivedDraft>
}

export const editorHistoryReader: CoreEditorHistoryReader = {
  list(target) {
    return $fetch<CoreEditorVersion[]>(editorHistoryUrl(target), { retry: 0 })
  },
  draft(target, revision) {
    return $fetch<CoreEditorArchivedDraft>(editorHistoryUrl(target) + '/' + revision + '/draft', { retry: 0 })
  },
}
