import type { AdminDetails } from '@/shared/api/generated'

type PermissionValue = boolean | { scope?: number | string | null } | null | undefined

const getActionPermission = (admin: AdminDetails | null | undefined, resource: string, action: string): PermissionValue => {
  const permissions = admin?.role?.permissions as Record<string, Record<string, PermissionValue> | null | undefined> | null | undefined
  return permissions?.[resource]?.[action]
}

const isScopeNone = (value: PermissionValue) => typeof value === 'object' && value !== null && Number(value.scope) === 0
const isScopeAllValue = (value: PermissionValue) => typeof value === 'object' && value !== null && Number(value.scope) === 2
const READ_ACTIONS = new Set(['read', 'read_simple', 'read_general', 'logs', 'stats'])

export const isOwner = (admin: AdminDetails | null | undefined) => admin?.role?.is_owner === true
export const isLimited = (admin: AdminDetails | null | undefined) => admin?.status === 'limited' || admin?.is_limited === true

export const hasPermission = (admin: AdminDetails | null | undefined, resource: string, action: string) => {
  if (isOwner(admin)) return true
  if (isLimited(admin)) {
    if (admin?.role?.disabled_when_limited) return false
    if (!READ_ACTIONS.has(action)) return false
  }
  const value = getActionPermission(admin, resource, action)
  if (value === true) return true
  if (isScopeNone(value)) return false
  return typeof value === 'object' && value !== null && value.scope != null
}

export function canCreateCoreDocument(admin: AdminDetails | null | undefined) {
  return ['read', 'create', 'update'].every(action => hasPermission(admin, 'cores', action))
}

export function canReadNodeConnections(admin: AdminDetails | null | undefined) {
  return hasPermission(admin, 'nodes', 'read') && hasPermission(admin, 'nodes', 'stats') &&
    hasPermission(admin, 'nodes', 'logs') && hasPermission(admin, 'cores', 'read') &&
    hasPermission(admin, 'subscriptions', 'read')
}

export const hasScopeAll = (admin: AdminDetails | null | undefined, resource: string, action: string) => {
  if (isOwner(admin)) return true
  if (!hasPermission(admin, resource, action)) return false
  const value = getActionPermission(admin, resource, action)
  return value === true || isScopeAllValue(value)
}

export function canBrowseSubscriptionOwners(viewer: AdminDetails | null | undefined) {
  return hasScopeAll(viewer, 'subscriptions', 'read') && hasScopeAll(viewer, 'admins', 'read')
}

export function canPreviewAdminSubscriptions(viewer: AdminDetails | null | undefined, targetId: number | null | undefined) {
  if (!targetId || !Number.isSafeInteger(targetId) || targetId <= 0 || !hasPermission(viewer, 'subscriptions', 'read')) return false
  return viewer?.id === targetId || canBrowseSubscriptionOwners(viewer)
}

/**
 * Full dashboard pages are exposed by the resource `read` permission only.
 * Simple read permissions are reserved for selector/dropdown endpoints and do
 * not grant page access.
 */
export const canReadResourcePage = (admin: AdminDetails | null | undefined, resource: string) => {
  if (isOwner(admin)) return true
  return hasPermission(admin, resource, 'read')
}

export const canManageResource = (admin: AdminDetails | null | undefined, resource: string, mutationActions: readonly string[] = ['create', 'update', 'delete']) => {
  if (isOwner(admin)) return true
  if (!hasPermission(admin, resource, 'read')) return false
  return mutationActions.some(action => hasPermission(admin, resource, action))
}

export const roleLabel = (admin: AdminDetails | null | undefined) => admin?.role?.name || 'operator'
