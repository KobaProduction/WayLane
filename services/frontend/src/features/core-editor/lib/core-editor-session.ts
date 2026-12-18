import { numericCoreRevision } from '@/entities/core-config'
import type { CoreResponse } from '@/shared/api/generated'
import type { CoreEditorEngineId } from '../model/core-document-identity'

export interface CoreEditorSession {
  readonly engine: CoreEditorEngineId
  readonly documentId: string | number | null
  readonly revision: number | null
  readonly name: string
  readonly dirty: boolean
  readonly navigationDirty?: boolean
  /** A section-local form may block tab changes even when document-level drafts may not. */
  readonly blockInDocumentNavigation?: boolean
  readonly saving: boolean
  isSaving?: () => boolean
  readonly canSave?: boolean
  readonly saveLabel?: string
  readonly undo?: () => void
  readonly redo?: () => void
  readonly openVersion?: (revision: number, draft: {
    name: string; config?: unknown; exclude_inbound_tags?: string[]; fallbacks_inbound_tags?: string[]
  }) => Promise<void>
  /** Optional authoritative refresh supplied by adapters which can reload their document. */
  readonly reload?: () => Promise<unknown>
  readonly showRestart?: boolean
  readonly restartNodes?: boolean
  onSave: () => void
  onDiscard: () => void
  onCancel: () => void
  onRestartChange?: (value: boolean) => void
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonicalJson(item)]))
  }
  return value
}

/** The generated response can lag the API. Trust only a positive server integer, never a default. */
export const coreDocumentRevision = numericCoreRevision

export function loadedNumericCoreRevision(core: CoreResponse | undefined, hydratedFingerprint: string | null): number | null {
  if (!core || !hydratedFingerprint || coreServerFingerprint(core) !== hydratedFingerprint) return null
  return numericCoreRevision(core)
}

/** Match the exact hydrated server state before an existing version is saved. */
export function coreServerFingerprint(core: CoreResponse): string {
  return JSON.stringify([core.id, core.name, core.type ?? null, coreDocumentRevision(core),
    [...(core.fallbacks_inbound_tags ?? [])].sort(),
    [...(core.exclude_inbound_tags ?? [])].sort(), canonicalJson(core.config)])
}

export function classifyCoreRefetch(baseline: string | null, incoming: string, dirty: boolean): 'unchanged' | 'rehydrate' | 'conflict' {
  if (baseline === incoming) return 'unchanged'
  return dirty ? 'conflict' : 'rehydrate'
}

export function shouldBlockCoreNavigation(currentPath: string, nextPath: string, dirty: boolean, saving: boolean): boolean {
  return currentPath !== nextPath && (dirty || saving)
}
