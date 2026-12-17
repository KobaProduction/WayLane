import type { QueryClient, QueryKey } from '@tanstack/react-query'
import type { AdminDetails, AdminsResponse, GetAdminsParams } from '@/shared/api/generated'
import { getAdminStatus } from '../model/status'

const ADMINS_QUERY_KEY = '/api/admins'

const toNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

const toTimestamp = (value: unknown): number => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed)) return parsed
    const asNumber = Number(value)
    if (Number.isFinite(asNumber)) return asNumber
  }
  return 0
}

const readAdminsParamsFromKey = (queryKey: QueryKey): GetAdminsParams | undefined => {
  if (!Array.isArray(queryKey)) return undefined
  if (queryKey[0] !== ADMINS_QUERY_KEY) return undefined
  const maybeParams = queryKey[1]
  if (!maybeParams || typeof maybeParams !== 'object' || Array.isArray(maybeParams)) return undefined
  return maybeParams as GetAdminsParams
}

const includesIgnoreCase = (value: string | null | undefined, needle: string): boolean => {
  if (!value) return false
  return value.toLowerCase().includes(needle.toLowerCase())
}

const isDisabled = (admin: AdminDetails): boolean => getAdminStatus(admin) === 'disabled'
const isLimited = (admin: AdminDetails): boolean => getAdminStatus(admin) === 'limited'

const sameAdmin = (left: AdminDetails, right: AdminDetails): boolean => {
  if (left.id != null && right.id != null) {
    return left.id === right.id
  }

  return left.username === right.username
}

const getCreatedAt = (admin: AdminDetails): unknown => {
  return (admin as AdminDetails & { created_at?: string | number | null }).created_at
}

const matchesAdminFilters = (admin: AdminDetails, params?: GetAdminsParams): boolean => {
  if (!params) return true

  if (params.username && params.username.trim() !== '') {
    const term = params.username.trim().toLowerCase()
    if (!includesIgnoreCase(admin.username, term)) {
      return false
    }
  }

  return true
}

function compareAdminField(a: AdminDetails, b: AdminDetails, field: string) {
  switch (field) {
    case 'used_traffic': return (a.used_traffic ?? 0) - (b.used_traffic ?? 0)
    case 'created_at': return toTimestamp(getCreatedAt(a)) - toTimestamp(getCreatedAt(b))
    default: return a.username.localeCompare(b.username)
  }
}

const compareBySort = (a: AdminDetails, b: AdminDetails, sort?: string | null): number => {
  const resolvedSort = sort && sort.trim() !== '' ? sort : '-created_at'
  const desc = resolvedSort.startsWith('-')
  const comparison = compareAdminField(a, b, desc ? resolvedSort.slice(1) : resolvedSort)
  return desc ? -comparison : comparison
}

const shouldInsertIntoQueryPage = (params?: GetAdminsParams): boolean => {
  const offset = toNumber(params?.offset) ?? 0
  return offset <= 0
}

const decrementStatusCount = (active: number, disabled: number, limited: number, admin: AdminDetails) => {
  if (isDisabled(admin)) {
    return { active, disabled: Math.max(0, disabled - 1), limited }
  }
  if (isLimited(admin)) {
    return { active, disabled, limited: Math.max(0, limited - 1) }
  }
  return { active: Math.max(0, active - 1), disabled, limited }
}

const incrementStatusCount = (active: number, disabled: number, limited: number, admin: AdminDetails) => {
  if (isDisabled(admin)) {
    return { active, disabled: disabled + 1, limited }
  }
  if (isLimited(admin)) {
    return { active, disabled, limited: limited + 1 }
  }
  return { active: active + 1, disabled, limited }
}

function readStatusCounts(data: AdminsResponse) {
  return { active: data.active, disabled: data.disabled, limited: data.limited || 0 }
}

function movedStatusCounts(data: AdminsResponse, previous: AdminDetails, next: AdminDetails) {
  const { active, disabled, limited } = readStatusCounts(data)
  if (getAdminStatus(previous) === getAdminStatus(next)) return { active, disabled, limited }
  const dec = decrementStatusCount(active, disabled, limited, previous)
  return incrementStatusCount(dec.active, dec.disabled, dec.limited, next)
}

function sortedInsert(admins: AdminDetails[], admin: AdminDetails, sort?: string | null) {
  const resolvedSort = sort && sort.trim() !== '' ? sort : '-created_at'
  if (resolvedSort === '-created_at') return [admin, ...admins]
  if (resolvedSort === 'created_at') return [...admins, admin]
  return [...admins, admin].sort((a, b) => compareBySort(a, b, resolvedSort))
}

function removeMatchedAdmin(data: AdminsResponse, admin: AdminDetails, keepAdmin: (item: AdminDetails) => boolean) {
  const { active, disabled, limited } = readStatusCounts(data)
  return {
    ...data,
    admins: data.admins.filter(keepAdmin),
    total: Math.max(0, data.total - 1),
    ...decrementStatusCount(active, disabled, limited, admin),
  }
}

function updateExistingAdmin(data: AdminsResponse, previous: AdminDetails, next: AdminDetails, matchesFilters: boolean) {
  const matches = (item: AdminDetails) => sameAdmin(item, next)
  if (!matchesFilters) return removeMatchedAdmin(data, previous, item => !matches(item))
  return {
    ...data,
    admins: data.admins.map(item => matches(item) ? next : item),
    ...movedStatusCounts(data, previous, next),
  }
}

function addAdminToPage(data: AdminsResponse, admin: AdminDetails, sort?: string | null) {
  const { active, disabled, limited } = readStatusCounts(data)
  return {
    ...data,
    admins: sortedInsert(data.admins, admin, sort),
    total: data.total + 1,
    ...incrementStatusCount(active, disabled, limited, admin),
  }
}

function clampAdminPage(data: AdminsResponse | undefined, limit: number | undefined) {
  if (data && limit && limit > 0 && data.admins.length > limit) return { ...data, admins: data.admins.slice(0, limit) }
  return data
}

function upsertInSingleAdminsQuery(oldData: AdminsResponse, admin: AdminDetails, params: GetAdminsParams | undefined, allowInsert: boolean) {
  const data = oldData.admins ? oldData : { ...oldData, admins: [] }
  const previous = data.admins.find(item => sameAdmin(item, admin))
  const matchesFilters = matchesAdminFilters(admin, params)
  let updated: AdminsResponse | undefined
  if (previous) updated = updateExistingAdmin(data, previous, admin, matchesFilters)
  else if (allowInsert && matchesFilters && shouldInsertIntoQueryPage(params)) updated = addAdminToPage(data, admin, params?.sort)
  return clampAdminPage(updated, toNumber(params?.limit))
}

function updateCachedAdminQueries(
  queryClient: QueryClient, update: (data: AdminsResponse, key: QueryKey) => AdminsResponse | undefined,
) {
  const cachedQueries = queryClient.getQueriesData<AdminsResponse>({ queryKey: [ADMINS_QUERY_KEY], exact: false })
  for (const [key, data] of cachedQueries) {
    if (!data) continue
    const next = update(data, key)
    if (next) queryClient.setQueryData(key, next)
  }
}

export const upsertAdminInAdminsCache = (queryClient: QueryClient, admin: AdminDetails, options?: { allowInsert?: boolean }) => {
  updateCachedAdminQueries(queryClient, (data, key) =>
    upsertInSingleAdminsQuery(data, admin, readAdminsParamsFromKey(key), options?.allowInsert ?? false))
}

export const removeAdminFromAdminsCache = (queryClient: QueryClient, adminId: number) => {
  updateCachedAdminQueries(queryClient, data => {
    const existing = data.admins.find(admin => admin.id === adminId)
    if (existing) return removeMatchedAdmin(data, existing, admin => admin.id !== adminId)
  })
}

export const patchAdminInAdminsCache = (queryClient: QueryClient, adminId: number, patch: Partial<AdminDetails>) => {
  updateCachedAdminQueries(queryClient, data => {
    const previous = data.admins.find(admin => admin.id === adminId)
    if (!previous) return
    const next = { ...previous, ...patch }
    return {
      ...data,
      admins: data.admins.map(admin => admin.id === adminId ? next : admin),
      ...movedStatusCounts(data, previous, next),
    }
  })
}
