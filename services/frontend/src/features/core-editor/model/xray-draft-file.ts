import { getCoreEditorAdapter } from '../lib/core-editor-adapters'
import type { CoreEditorStoreState } from './core-editor-store'
import { isJsonRecord, readXrayRawTab } from './xray-raw-draft'

const xray = getCoreEditorAdapter('xray')
const MAX_DRAFT_FILE_BYTES = 256 * 1024

type DraftStatus = Pick<CoreEditorStoreState, 'isNew' | 'kind' | 'hydrated' | 'dirty' | 'monacoDirty' | 'rawSectionPending'>

export function isNewXrayDraft(state: DraftStatus) {
  return state.hydrated && state.isNew && state.kind === 'xray'
}

export function acceptsXrayDraftFile(state: DraftStatus) {
  return isNewXrayDraft(state) && !state.dirty && !state.monacoDirty && !state.rawSectionPending
}

export function containsProtectedProjection(value: unknown): boolean {
  if (isJsonRecord(value) && value.format === 'waylane.blazecore.protected.v2') return true
  const visit = [value]
  while (visit.length) {
    const node = visit.pop()
    if (node === null || typeof node !== 'object') continue
    if (Object.prototype.hasOwnProperty.call(node, '$waylane_protected')) return true
    for (const child of Object.values(node)) visit.push(child)
  }
  return false
}

export async function readXrayDraftFile(file: File): Promise<string | null> {
  if (file.size === 0 || file.size > MAX_DRAFT_FILE_BYTES) return null
  const text = await file.text()
  const raw = readXrayRawTab(text, 'all')
  if (!raw.ok || containsProtectedProjection(raw.parsed)) return null
  const parsed = xray.parseDocument(raw.parsed)
  if (!parsed.ok || parsed.errors.length > 0) return null
  return xray.validateDocument(parsed.model).status === 'valid' ? text : null
}
