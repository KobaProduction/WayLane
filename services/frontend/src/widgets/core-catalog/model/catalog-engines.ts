import { isArchivedCoreHint } from '@/entities/core-config'
import type { ConfigCatalogEngine, ConfigEngine } from '@/entities/core-config'

export const activeCatalogEngines = ['xray', 'blazecore'] as const
export type ActiveCatalogEngine = ConfigEngine
export type CatalogEngine = ConfigCatalogEngine

/** Historical filters can only show metadata, never active saved documents. */
export function catalogEngine(value: string | null): CatalogEngine {
  if (isArchivedCoreHint(value)) return 'legacy'
  return value === 'blazecore' ? 'blazecore' : 'xray'
}
