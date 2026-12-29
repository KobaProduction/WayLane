export const catalogStatuses = ['active', 'disabled', 'on_hold', 'limited', 'expired'] as const
export const catalogSorts = ['-created_at', 'created_at', 'expire_at', '-expire_at', 'used_traffic', '-used_traffic', '-last_traffic_at', 'last_traffic_at'] as const
export const catalogPageSize = 30
export const catalogGroupLimit = 100

export type CatalogStatus = typeof catalogStatuses[number]
export type CatalogSort = typeof catalogSorts[number]
export type CatalogFilters = { uuid: string; status: CatalogStatus | ''; sort: CatalogSort; groups: number[] }
export type CatalogLocation = CatalogFilters & { offset: number }

function readEnum<const Values extends readonly string[]>(value: string | null, valid: Values): Values[number] | undefined {
  return value && valid.includes(value) ? value : undefined
}

function positiveIds(values: string[]) {
  return [...new Set(values.map(Number).filter(value => Number.isSafeInteger(value) && value > 0))]
    .slice(0, catalogGroupLimit).sort((a, b) => a - b)
}

export function readCatalogLocation(params: URLSearchParams): CatalogLocation {
  const offset = Number(params.get('offset')) || 0
  const term = params.get('uuid') ?? ''
  return {
    uuid: /^[\da-f][\da-f-]{0,35}$/i.test(term) ? term.toLowerCase() : '',
    status: readEnum(params.get('status'), catalogStatuses) ?? '',
    sort: readEnum(params.get('sort'), catalogSorts) ?? '-created_at',
    groups: positiveIds(params.getAll('group')),
    offset: Number.isSafeInteger(offset) && offset > 0 ? Math.floor(offset / catalogPageSize) * catalogPageSize : 0,
  }
}

export function updateCatalogLocation(previous: URLSearchParams, next: CatalogLocation) {
  const params = new URLSearchParams(previous)
  for (const key of ['uuid', 'status', 'sort', 'group', 'offset']) params.delete(key)
  if (next.uuid) params.set('uuid', next.uuid.toLowerCase())
  if (next.status) params.set('status', next.status)
  if (next.sort !== '-created_at') params.set('sort', next.sort)
  for (const id of next.groups.slice(0, catalogGroupLimit)) params.append('group', String(id))
  if (next.offset) params.set('offset', String(next.offset))
  return params
}

export function catalogApiQuery(filters: CatalogLocation, ownerId: number | null = null) {
  const query = new URLSearchParams({ limit: String(catalogPageSize), offset: String(filters.offset), sort: filters.sort })
  if (ownerId !== null) query.set('owner_id', String(ownerId))
  if (filters.uuid) query.set('uuid_search', filters.uuid)
  if (filters.status) query.set('technical_status', filters.status)
  for (const id of filters.groups) query.append('group_ids', String(id))
  return query.toString()
}

export function selectCatalogOwner(previous: URLSearchParams, ownerId: number | null) {
  const params = new URLSearchParams(previous)
  params.delete('offset')
  params.delete('owner')
  params.delete('subscription')
  if (ownerId !== null) params.set('owner', String(ownerId))
  return params
}
