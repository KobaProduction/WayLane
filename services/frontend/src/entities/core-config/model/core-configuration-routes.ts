export const CORE_CONFIGURATIONS_PATH = '/core-configurations'
export const LEGACY_CORE_CONFIGURATIONS_PATH = '/nodes/cores'

export type ConfigEngine = 'xray' | 'blazecore'
export type ConfigCatalogEngine = ConfigEngine | 'legacy'
export type ConfigDocumentTab = 'assignments' | 'presets'

export function coreConfigurationListUrl(engine: ConfigCatalogEngine = 'xray'): string {
  return engine === 'xray' ? CORE_CONFIGURATIONS_PATH : CORE_CONFIGURATIONS_PATH + '?engine=' + engine
}

export function coreConfigurationDocumentUrl(id: string | number, engine: ConfigEngine, tab?: ConfigDocumentTab): string {
  const params = new URLSearchParams({ engine })
  if (tab) params.set('tab', tab)
  return CORE_CONFIGURATIONS_PATH + '/' + encodeURIComponent(id) + '?' + params
}

export function coreConfigurationDocumentId(path: string): string | undefined {
  for (const prefix of [CORE_CONFIGURATIONS_PATH, LEGACY_CORE_CONFIGURATIONS_PATH]) {
    if (!path.startsWith(prefix + '/')) continue
    const id = path.slice(prefix.length + 1).replace(/\/$/, '')
    if (id && !id.includes('/')) return id
  }
  return undefined
}

export function isArchivedCoreHint(value: string | null): boolean {
  return value === 'wg' || value === 'legacy' || value === 'singbox' || value === 'mtproto'
}
