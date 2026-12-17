import type { CoreEditorSession } from '../lib/core-editor-session'
import { resolveCoreDocumentIdentity } from './core-document-identity'

type RestoreDraft = NonNullable<CoreEditorSession['openVersion']>
export type CoreEditorArchivedDraft = Parameters<RestoreDraft>[1]

export type CoreEditorHistoryTarget = {
  engine: Exclude<CoreEditorSession['engine'], 'wg'>
  identifier: string
  revision: number
}

export function isDocumentRevision(value: number | null): value is number {
  return value !== null && Number.isSafeInteger(value) && value > 0
}

export function editorHistoryTarget(session: CoreEditorSession | null): CoreEditorHistoryTarget | null {
  if (!session) return null
  const { engine, documentId, revision, openVersion } = session
  if (engine === 'wg' || !documentId || !isDocumentRevision(revision) || !openVersion) return null
  const document = resolveCoreDocumentIdentity(String(documentId), engine)
  if (document?.engine !== engine || document.documentId === 'new') return null
  return { engine, identifier: document.documentId, revision }
}

export function isSameHistoryTarget(base: CoreEditorHistoryTarget | null, current: CoreEditorHistoryTarget | null) {
  return base !== null && current !== null && base.engine === current.engine &&
    base.identifier === current.identifier && base.revision === current.revision
}

function mayReplaceDraft(session: CoreEditorSession) {
  return !session.navigationDirty && !session.dirty && !session.saving && session.isSaving?.() !== true
}

export function historyRestorer(
  base: CoreEditorHistoryTarget | null, current: CoreEditorSession | null,
): RestoreDraft | undefined {
  if (!current || !mayReplaceDraft(current) || !isSameHistoryTarget(base, editorHistoryTarget(current))) return undefined
  return current.openVersion
}

export function editorHistoryUrl({ engine, identifier }: CoreEditorHistoryTarget): string {
  return '/api/cores/history/' + engine + '/' + encodeURIComponent(identifier)
}

/** A read response may arrive after a refetch, an edit, permission loss, or a switch to another document. */
export async function stageEditorHistoryDraft(
  base: CoreEditorHistoryTarget, revision: number, current: () => CoreEditorSession | null,
  readDraft: () => Promise<CoreEditorArchivedDraft>,
): Promise<boolean> {
  if (!isDocumentRevision(revision) || !historyRestorer(base, current())) return false
  const draft = await readDraft()
  const restore = historyRestorer(base, current())
  if (!restore) return false
  await restore(revision, draft)
  return true
}
