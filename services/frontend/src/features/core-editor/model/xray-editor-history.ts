import type { CoreResponse } from '@/shared/api/generated'
import { getCoreEditorAdapter } from '../lib/core-editor-adapters'
import { coreDocumentRevision, coreServerFingerprint } from '../lib/core-editor-session'

const xrayAdapter = getCoreEditorAdapter('xray')

export function loadedXrayRevision(core: CoreResponse | undefined, hydratedFingerprint: string | null): number | null {
  if (core?.type !== 'xray' || !hydratedFingerprint || coreServerFingerprint(core) !== hydratedFingerprint) return null
  return coreDocumentRevision(core)
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stringTags(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(tag => typeof tag === 'string')
}

export function importXrayHistoryDraft(archived: unknown) {
  if (!record(archived) || typeof archived.name !== 'string' || !archived.name.trim() || !record(archived.config)) return null
  const { exclude_inbound_tags, fallbacks_inbound_tags } = archived
  if (!stringTags(exclude_inbound_tags) || !stringTags(fallbacks_inbound_tags)) return null
  const parsed = xrayAdapter.parseDocument(archived.config)
  if (!parsed.ok || parsed.errors.length > 0) return null
  return {
    coreName: archived.name,
    xrayProfile: parsed.model,
    excludeInboundTags: [...exclude_inbound_tags],
    fallbacksInboundTags: [...fallbacks_inbound_tags],
    xrayImportWarnings: parsed.warnings,
    dirty: true,
  }
}

export function xrayExpectedRevision(creating: boolean, kind: string, revision: number | null) {
  return !creating && kind === 'xray' && revision !== null ? { expected_revision: revision } : {}
}
