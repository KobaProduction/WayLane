export const activeCatalogEngines = ['xray', 'blazecore'] as const
export type ActiveCatalogEngine = typeof activeCatalogEngines[number]
export type CatalogEngine = ActiveCatalogEngine | 'wg' | 'legacy'

/** Archived catalogs remain readable by bookmark, but are never creation targets. */
export function catalogEngine(value: string | null): CatalogEngine {
  if (value === 'wg' || value === 'legacy' || value === 'blazecore') return value
  return 'xray'
}
