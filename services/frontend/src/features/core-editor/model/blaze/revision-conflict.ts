import { getErrorStatus } from '@/shared/lib/error-utils'

export function isBlazeRevisionMismatch(error: unknown): boolean {
  const detail = (error as { data?: { detail?: unknown } } | null)?.data?.detail
  return getErrorStatus(error) === 409 && typeof detail === 'string' &&
    detail.startsWith('Saved configuration changed; reload editor before ')
}

export function canReplaceBlazeDraft(
  previous: { id: string; revision: number },
  next: { id: string; revision: number; editor_format?: string },
): boolean {
  return previous.id === next.id && next.editor_format === 'json-v1' &&
    Number.isSafeInteger(next.revision) && next.revision > previous.revision
}
