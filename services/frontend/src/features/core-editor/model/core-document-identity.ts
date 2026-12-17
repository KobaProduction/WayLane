export type CoreEditorEngineId = 'xray' | 'wg' | 'blazecore'
type RouteEngine = Exclude<CoreEditorEngineId, 'wg'>

export interface CoreDocumentIdentity {
  documentId: string
  engine: RouteEngine
  key: string
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const positiveId = /^\d+$/
const knownEngine = (value: string) => value === 'xray' || value === 'blazecore' || value === 'wg'

/**
 * A saved document's ID selects its API family; engine/kind hints cannot
 * send it to the other API. The numeric adapter reads the actual saved type
 * before hydrating, including an older server's existing WG records.
 */
export function resolveCoreDocumentIdentity(coreId: string | undefined, requestedEngine: string | null): CoreDocumentIdentity | null {
  if (!coreId || (requestedEngine && !knownEngine(requestedEngine))) return null

  if (coreId === 'new') {
    // Embedded WireGuard remains available, but this is not a new-doc engine.
    if (requestedEngine === 'wg') return null
    const engine = requestedEngine === 'blazecore' ? 'blazecore' : 'xray'
    return { documentId: 'new', engine, key: 'new:' + engine }
  }

  if (uuid.test(coreId)) {
    const id = coreId.toLowerCase()
    return { documentId: id, engine: 'blazecore', key: 'blazecore:' + id }
  }

  if (positiveId.test(coreId) && Number.isSafeInteger(Number(coreId)) && Number(coreId) > 0) {
    const id = String(Number(coreId))
    return { documentId: id, engine: 'xray', key: 'numeric:' + id }
  }
  return null
}

export function resolveCoreEditorEngine(coreId: string | undefined, requestedEngine: string | null): RouteEngine | null {
  return resolveCoreDocumentIdentity(coreId, requestedEngine)?.engine ?? null
}

export function requestedCoreEngine(params: URLSearchParams) {
  return params.get('engine') ?? params.get('kind')
}

interface RouteLocation {
  pathname: string
  search: string
}

function locationIdentity(location: RouteLocation) {
  const match = /^\/nodes\/cores\/([^/]+)\/?$/.exec(location.pathname)
  if (!match) return null
  return resolveCoreDocumentIdentity(match[1], requestedCoreEngine(new URLSearchParams(location.search)))
}

export function shouldBlockCoreEditorTransition(
  current: RouteLocation,
  next: RouteLocation,
  { navigationDirty, saving, blockInDocumentNavigation }: {
    navigationDirty: boolean
    saving: boolean
    blockInDocumentNavigation?: boolean
  },
) {
  if (!navigationDirty && !saving) return false
  if (current.pathname === next.pathname && current.search === next.search) return false
  if (saving) return true
  const currentDocument = locationIdentity(current)
  const nextDocument = locationIdentity(next)
  if (!currentDocument || currentDocument.key !== nextDocument?.key) return true
  return blockInDocumentNavigation !== false && current.search !== next.search
}
