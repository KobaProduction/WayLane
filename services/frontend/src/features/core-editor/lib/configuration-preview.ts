import { isProjectedTarget, isTargetCollection } from './blaze-json-targets'
import { isPlainObject, parseJsonObjectInput } from './stream-form-fields'

const mask = '••••••'
const privateFields = new Set([
  'privatekey', 'presharedkey', 'password', 'pass', 'secret', 'secretkey', 'shortids', 'shortid',
  'mldsa65seed', 'decryption', 'encryption', 'key', 'keyfile', 'certificate', 'id', 'uuid', 'token', 'waylanedocumentsecrets',
])

export function previewText(document: unknown, plaintext = false) {
  if (plaintext) return JSON.stringify(document, null, 2)
  return JSON.stringify(document, (key, value) => {
    return hidden(key, value) ? mask : value
  }, 2)
}

function hidden(key: string, value: unknown) {
  if (isPlainObject(value) && Object.prototype.hasOwnProperty.call(value, '$waylane_protected')) return true
  if (value === 'none' && (key === 'encryption' || key === 'decryption')) return false
  return privateFields.has(key.replace(/_/g, '').toLowerCase())
}

function itemIdentity(item: unknown) {
  if (!isPlainObject(item)) return undefined
  if (typeof item.publicKey === 'string' && item.publicKey) return 'key:' + item.publicKey
  if (typeof item.tag === 'string' && item.tag) return 'tag:' + item.tag
  return undefined
}

function uniqueItems(items: unknown[]) {
  const index = new Map<string, number | null>()
  items.forEach((item, position) => {
    const id = itemIdentity(item)
    if (id) index.set(id, index.has(id) ? null : position)
  })
  return index
}

function restoreTargets(items: unknown[], source: unknown[]) {
  if (items.length !== source.length) throw Error('Target count changed')
  return items.map((item, index) => {
    const original = source[index]
    if (!isProjectedTarget(original, index) || !isProjectedTarget(item, index)) throw Error('Invalid target index')
    return { target_index: index, fields: restoreValue('fields', item.fields, original.fields) }
  })
}

function restoreArray(key: string, items: unknown[], original: unknown) {
  const source = Array.isArray(original) ? original : []
  if (isTargetCollection(key)) return restoreTargets(items, source)
  const before = uniqueItems(source)
  const after = uniqueItems(items)
  const unchanged = previewText(source) === JSON.stringify(items, null, 2)
  return items.map((item, index): unknown => {
    const id = itemIdentity(item)
    const position = id ? before.get(id) : unchanged ? index : undefined
    const safe = position != null && (!id || after.get(id) === index)
    return restoreValue(String(index), item, safe ? source[position] : undefined)
  })
}

function restoreValue(key: string, value: unknown, original: unknown): unknown {
  if (value === mask) {
    if (original === undefined || !hidden(key, original)) throw Error('Unknown masked field')
    return original
  }
  if (Array.isArray(value)) return restoreArray(key, value, original)
  if (!isPlainObject(value)) return value
  if (Object.prototype.hasOwnProperty.call(value, '$waylane_protected')) throw Error('Unexpected marker')
  const base = isPlainObject(original) ? original : {}
  return Object.fromEntries(Object.entries(value).map(([field, item]) =>
    [field, restoreValue(field, item, Object.prototype.hasOwnProperty.call(base, field) ? base[field] : undefined)]))
}

function references(value: unknown, path: string[] = [], result: string[] = []): string[] {
  if (!Array.isArray(value) && !isPlainObject(value)) return result
  for (const key of Object.keys(value).sort()) {
    const child = (value as Record<string, unknown>)[key]
    const next = [...path, key]
    if (key === '$preset' || key === 'waylanePresetId' || key === 'waylaneTlsPresetId') {
      result.push(JSON.stringify([next, child]))
    }
    references(child, next, result)
  }
  if (isPlainObject(value) && '$preset' in value) result.push(JSON.stringify([path, value.id, value.version]))
  return result
}

export function parseJsonSource(text: string, source: unknown, plaintext = false) {
  const result = parseJsonObjectInput(text)
  if (!result.ok || !result.value) return null
  try {
    if (plaintext) return JSON.stringify(references(result.value)) === JSON.stringify(references(source)) ? result.value : null
    return restoreValue('', result.value, source) as Record<string, unknown>
  } catch {
    return null
  }
}
