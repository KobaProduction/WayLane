import { getErrorStatus } from '@/shared/lib/error-utils'

export function isDocumentRevisionMismatch(error: unknown): boolean {
  const detail = (error as { data?: { detail?: { code?: string } } } | null)?.data?.detail
  return getErrorStatus(error) === 409 && detail?.code === 'document_revision_conflict'
}

export function canReplaceBlazeDraft(
  previous: { id: string; revision: number },
  next: { id: string; revision: number; editor_format?: string },
): boolean {
  return previous.id === next.id && next.editor_format === 'json-v1' &&
    Number.isSafeInteger(next.revision) && next.revision > previous.revision
}
