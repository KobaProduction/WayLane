import { deleteCoreConfig, createCoreConfig, getCoreConfig } from '@/shared/api/generated'
import { $fetch } from '@/shared/api/http'
import { isSavedBlazeCoreId, numericCoreEngine, type ConfigurationOption } from '@/entities/core-config'

type Saved = { id: string; revision: number }
type SavedAction = { item: Saved; kind: 'copy' | 'rename' | 'delete' }
export type LibraryAction = { kind: 'copy'; item: ConfigurationOption } | { kind: 'delete'; items: ConfigurationOption[] }

function validateDocument(item: Saved) {
  if (!isSavedBlazeCoreId(item.id) || !Number.isSafeInteger(item.revision) || item.revision < 1) throw new Error('Invalid saved document')
}

export function documentActionRequest({ item, kind }: SavedAction, actionName: string) {
  validateDocument(item)
  const documentUrl = '/api/core-configurations/blazecore/' + item.id
  const body = { expected_revision: item.revision, name: actionName.trim() }
  if (kind === 'copy') return $fetch<{ id: string }>(documentUrl + '/copy', { method: 'POST', retry: 0, body })
  if (kind === 'rename') return $fetch(documentUrl, { method: 'PATCH', body }).then(() => null)
  return $fetch(documentUrl + '?expected_revision=' + item.revision, { method: 'DELETE', retry: 0 }).then(() => null)
}

function xrayId(item: ConfigurationOption) {
  const id = Number(item.id)
  if (item.engine !== 'xray' || !Number.isSafeInteger(id) || id < 1) throw new Error('Invalid Xray profile')
  return id
}

async function duplicate(item: ConfigurationOption, name: string) {
  if (item.saved) return documentActionRequest({ item: item.saved, kind: 'copy' }, name)
  const id = xrayId(item)
  const source = await getCoreConfig(id)
  if (source.id !== id || !numericCoreEngine(source.type)) throw new Error('Unexpected profile')
  const { config, exclude_inbound_tags, fallbacks_inbound_tags } = source
  return createCoreConfig({ name: name.trim(), type: 'xray', config, exclude_inbound_tags, fallbacks_inbound_tags })
}

function removal(item: ConfigurationOption) {
  const { saved } = item
  if (!saved) {
    const id = xrayId(item)
    return () => deleteCoreConfig(id)
  }
  validateDocument(saved)
  if (item.engine !== 'blazecore' || item.id !== saved.id) throw new Error('Invalid saved document')
  return () => documentActionRequest({ item: saved, kind: 'delete' }, '')
}

export async function removeConfigurations(items: ConfigurationOption[], prepare: (item: ConfigurationOption) => () => Promise<unknown> = removal) {
  const commands = items.map(prepare)
  if (new Set(items.map(item => item.id)).size !== commands.length) throw new Error('Duplicate selection')
  const failed: ConfigurationOption[] = []
  for (const [index, command] of commands.entries()) {
    try { await command() }
    catch { failed.push(items[index]) }
  }
  return failed
}

export async function submitLibraryAction(action: LibraryAction, name: string) {
  if (action.kind === 'copy') {
    await duplicate(action.item, name)
    return []
  }
  return removeConfigurations(action.items)
}
