import { coreConfigurationDocumentUrl } from './core-configuration-routes'

/** Saved document navigation keeps the chosen engine and unrelated search params. */
export function selectSavedDocument(current: URLSearchParams, id: string | null): URLSearchParams {
  const next = new URLSearchParams(current)
  if (id) next.set('config', id)
  else next.delete('config')
  return next
}

/** The existing PasarGuard Core route accepts numeric IDs; saved BlazeCore documents use UUIDs. */
export function isSavedBlazeCoreId(id: string | undefined): boolean {
  return typeof id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
}

/** Legacy catalogue deep links resolve to the shared editor route without losing context. */
export function savedBlazeCoreEditorUrl(id: string, tab?: 'inbounds' | 'assignments'): string {
  return coreConfigurationDocumentUrl(id, 'blazecore', tab === 'assignments' ? tab : undefined)
}
