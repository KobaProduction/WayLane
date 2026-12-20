import { CORE_CONFIGURATIONS_PATH, type ConfigurationOption } from '@/entities/core-config'

export function libraryPath(item: ConfigurationOption) {
  if (item.saved?.editor_format === 'unsupported') return '?engine=blazecore'
  return CORE_CONFIGURATIONS_PATH + '/' + encodeURIComponent(item.id)
}

export function libraryEngines(item: ConfigurationOption) {
  if (item.portable) return 'BlazeCore · Xray'
  return item.engine === 'xray' ? 'Xray' : 'BlazeCore'
}

export function filterLibrary(items: ConfigurationOption[], query: string) {
  const needle = query.trim().toLowerCase()
  if (!needle) return items
  return items.filter(item => item.name.toLowerCase().includes(needle) || libraryEngines(item).toLowerCase().includes(needle))
}
