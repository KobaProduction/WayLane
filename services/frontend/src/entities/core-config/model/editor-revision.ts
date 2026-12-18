/** Only omitted legacy discriminators use the historical Xray default. */
export function numericCoreEngine(discriminator: unknown): 'xray' | 'wg' | null {
  if (discriminator === 'wg') return 'wg'
  return discriminator === 'xray' || discriminator == null ? 'xray' : null
}

/** Use only the revision supplied by the loaded server snapshot. */
export function numericCoreRevision(document: unknown): number | null {
  if (document === null || typeof document !== 'object' || !('revision' in document)) return null
  const { revision } = document
  return typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0 ? revision : null
}

/** Creates have no base; an edit without a valid loaded revision must not be sent. */
export function numericCoreWriteFence(creating: boolean, revision: number | null) {
  if (creating) return {}
  return revision !== null && Number.isSafeInteger(revision) && revision > 0 ? { expected_revision: revision } : null
}
