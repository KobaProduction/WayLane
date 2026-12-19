import { isPlainRecord } from '@/shared/lib/is-plain-record'

export type SavedCoreDocument = {
  id: string
  name: string
  revision: number
  native_summary: { listener_count?: number; names?: string[] }
  created_at?: string
  updated_at: string
  editor_format?: 'json-v1' | 'unsupported'
}

type SavedCatalogPage = { items: SavedCoreDocument[]; next_offset: number | null }
const documentId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

function decodeSummary(value: unknown): SavedCoreDocument['native_summary'] {
  if (!isPlainRecord(value)) return {}
  return {
    listener_count: typeof value.listener_count === 'number' && Number.isSafeInteger(value.listener_count)
      && value.listener_count >= 0 ? value.listener_count : undefined,
    names: Array.isArray(value.names) ? value.names.filter(name => typeof name === 'string') : undefined,
  }
}

function decodeDocument(value: unknown): SavedCoreDocument {
  if (!isPlainRecord(value) || typeof value.id !== 'string' || !documentId.test(value.id)
    || typeof value.name !== 'string' || typeof value.revision !== 'number'
    || !Number.isSafeInteger(value.revision) || value.revision < 1) {
    throw new TypeError('Invalid saved core document in bounded catalog')
  }
  const format = value.editor_format
  return {
    id: value.id,
    name: value.name,
    revision: value.revision,
    native_summary: decodeSummary(value.native_summary),
    created_at: typeof value.created_at === 'string' ? value.created_at : undefined,
    updated_at: typeof value.updated_at === 'string' ? value.updated_at : '',
    editor_format: format === 'json-v1' || format === 'unsupported' ? format : undefined,
  }
}

export function decodeSavedCatalogPage(payload: unknown, offset: number, limit: number): SavedCatalogPage {
  if (!isPlainRecord(payload) || !Array.isArray(payload.items) || payload.items.length > limit) {
    throw new TypeError('Unavailable bounded saved core catalog')
  }
  const next = payload.next_offset
  if (next !== null && (typeof next !== 'number' || next !== offset + limit || payload.items.length !== limit)) {
    throw new TypeError('Missing or invalid bounded catalog cursor')
  }
  return { items: payload.items.map(decodeDocument), next_offset: typeof next === 'number' ? next : null }
}
