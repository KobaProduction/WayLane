import { z } from 'zod'

export type RoleScope = 0 | 1 | 2
export type RolePermissionFormValue = boolean | { scope: RoleScope }
export type RolePermissionFormMap = Record<string, Record<string, RolePermissionFormValue>>
export type RolePermissionInput = object | null | undefined

export type PermissionAction = {
  resource: string
  action: string
  scoped?: boolean
}

export type PermissionGroup = {
  labelKey: string
  actions: PermissionAction[]
}

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    labelKey: 'subscriptions',
    actions: [
      { resource: 'subscriptions', action: 'read', scoped: true },
      { resource: 'subscriptions', action: 'read_simple', scoped: true },
      { resource: 'subscriptions', action: 'create' },
      { resource: 'subscriptions', action: 'update', scoped: true },
      { resource: 'subscriptions', action: 'delete', scoped: true },
      { resource: 'subscriptions', action: 'reset_usage', scoped: true },
      { resource: 'subscriptions', action: 'revoke_sub', scoped: true },
      { resource: 'subscriptions', action: 'set_owner', scoped: true },
      { resource: 'subscriptions', action: 'activate_next_plan', scoped: true },
      { resource: 'subscriptions', action: 'set_entitlement', scoped: true },
    ],
  },
  {
    labelKey: 'admins',
    actions: [
      { resource: 'admins', action: 'read' },
      { resource: 'admins', action: 'read_simple' },
      { resource: 'admins', action: 'create' },
      { resource: 'admins', action: 'update' },
      { resource: 'admins', action: 'delete' },
      { resource: 'admins', action: 'reset_usage' },
      { resource: 'admins', action: 'passkeys' },
    ],
  },
  {
    labelKey: 'roles',
    actions: [
      { resource: 'admin_roles', action: 'read' },
      { resource: 'admin_roles', action: 'read_simple' },
      { resource: 'admin_roles', action: 'create' },
      { resource: 'admin_roles', action: 'update' },
      { resource: 'admin_roles', action: 'delete' },
    ],
  },
  {
    labelKey: 'apiKeys',
    actions: [
      { resource: 'api_keys', action: 'read', scoped: true },
      { resource: 'api_keys', action: 'read_simple', scoped: true },
      { resource: 'api_keys', action: 'create' },
      { resource: 'api_keys', action: 'update', scoped: true },
      { resource: 'api_keys', action: 'delete', scoped: true },
    ],
  },
  {
    labelKey: 'nodes',
    actions: [
      { resource: 'nodes', action: 'read' },
      { resource: 'nodes', action: 'read_simple' },
      { resource: 'nodes', action: 'create' },
      { resource: 'nodes', action: 'update' },
      { resource: 'nodes', action: 'delete' },
      { resource: 'nodes', action: 'reconnect' },
      { resource: 'nodes', action: 'update_core' },
      { resource: 'nodes', action: 'stats' },
      { resource: 'nodes', action: 'logs' },
    ],
  },
  {
    labelKey: 'coreHosts',
    actions: [
      { resource: 'cores', action: 'read' },
      { resource: 'cores', action: 'read_simple' },
      { resource: 'cores', action: 'create' },
      { resource: 'cores', action: 'update' },
      { resource: 'cores', action: 'delete' },
      { resource: 'hosts', action: 'read' },
      { resource: 'hosts', action: 'create' },
      { resource: 'hosts', action: 'update' },
    ],
  },
  {
    labelKey: 'groupsTemplates',
    actions: [
      { resource: 'groups', action: 'read' },
      { resource: 'groups', action: 'read_simple' },
      { resource: 'groups', action: 'create' },
      { resource: 'groups', action: 'update' },
      { resource: 'groups', action: 'delete' },
      { resource: 'templates', action: 'read' },
      { resource: 'templates', action: 'read_simple' },
      { resource: 'templates', action: 'create' },
      { resource: 'templates', action: 'update' },
      { resource: 'templates', action: 'delete' },
      { resource: 'client_templates', action: 'read' },
      { resource: 'client_templates', action: 'read_simple' },
      { resource: 'client_templates', action: 'create' },
      { resource: 'client_templates', action: 'update' },
      { resource: 'client_templates', action: 'delete' },
    ],
  },
  {
    labelKey: 'settings',
    actions: [
      { resource: 'settings', action: 'read' },
      { resource: 'settings', action: 'read_general' },
      { resource: 'settings', action: 'update' },
      { resource: 'system', action: 'read' },
      { resource: 'hwids', action: 'read' },
      { resource: 'hwids', action: 'delete' },
    ],
  },
]

const VALID_PERMISSION_ACTIONS = PERMISSION_GROUPS.reduce<Record<string, Set<string>>>((acc, group) => {
  for (const item of group.actions) {
    acc[item.resource] = acc[item.resource] || new Set()
    acc[item.resource].add(item.action)
  }
  return acc
}, {})

const SCOPED_PERMISSION_ACTIONS = PERMISSION_GROUPS.reduce<Record<string, Set<string>>>((acc, group) => {
  for (const item of group.actions) {
    if (!item.scoped) continue
    acc[item.resource] = acc[item.resource] || new Set()
    acc[item.resource].add(item.action)
  }
  return acc
}, {})

const normalizePermissionValue = (value: unknown): RolePermissionFormValue | undefined => {
  if (typeof value === 'boolean') return value
  if (!value || typeof value !== 'object') return undefined

  const rawScope = (value as { scope?: unknown }).scope
  const scope = typeof rawScope === 'string' ? Number(rawScope) : rawScope
  if (scope === 0 || scope === 1 || scope === 2) return { scope }

  return undefined
}

function sanitizeResourcePermissions(resource: string, actions: object, allowedActions: ReadonlySet<string>) {
  const cleaned: RolePermissionFormMap[string] = {}
  for (const [action, value] of Object.entries(actions)) {
    if (!allowedActions.has(action)) continue
    const normalized = normalizePermissionValue(value)
    if (normalized === undefined) continue
    if (typeof normalized === 'boolean' || SCOPED_PERMISSION_ACTIONS[resource]?.has(action)) {
      cleaned[action] = normalized
    }
  }
  return cleaned
}

export const sanitizeRolePermissions = (permissions: RolePermissionInput): RolePermissionFormMap => {
  const next: RolePermissionFormMap = {}
  for (const [resource, actions] of Object.entries(permissions || {})) {
    const allowedActions = VALID_PERMISSION_ACTIONS[resource]
    if (!allowedActions || !actions || typeof actions !== 'object') continue
    const cleaned = sanitizeResourcePermissions(resource, actions, allowedActions)
    if (Object.keys(cleaned).length) next[resource] = cleaned
  }
  return next
}

export const getRolePermissionScopeLimit = (value: RolePermissionFormValue | undefined): RoleScope => {
  if (value === true) return 2
  if (value && typeof value === 'object') {
    const scope = Number(value.scope)
    if (scope === 1 || scope === 2) return scope
  }
  return 0
}

/** A disabled action is still present in the API map after clearing a group. */
export function countEnabledPermissions(permissions?: RolePermissionInput): number {
  let total = 0
  for (const actions of Object.values(permissions ?? {})) {
    if (!actions || typeof actions !== 'object') continue
    for (const value of Object.values(actions)) {
      if (getRolePermissionScopeLimit(normalizePermissionValue(value)) > 0) total++
    }
  }
  return total
}

export const getRolePermissionAllowedScope = (item: PermissionAction, allowedPermissions?: RolePermissionFormMap): RoleScope => {
  if (!allowedPermissions) return 2
  return getRolePermissionScopeLimit(allowedPermissions[item.resource]?.[item.action])
}

export const isRolePermissionActionAllowed = (item: PermissionAction, allowedPermissions?: RolePermissionFormMap) => {
  if (!allowedPermissions) return true
  const allowedValue = allowedPermissions[item.resource]?.[item.action]
  if (item.scoped) return getRolePermissionScopeLimit(allowedValue) > 0
  return allowedValue === true
}

function limitActionValue(item: PermissionAction, current: RolePermissionFormValue, ceiling: RolePermissionFormMap) {
  if (!item.scoped) return typeof current === 'boolean' ? current : undefined
  const allowedScope = getRolePermissionAllowedScope(item, ceiling)
  return { scope: Math.min(getRolePermissionScopeLimit(current), allowedScope) as RoleScope }
}

export const limitRolePermissionsToAllowed = (permissions?: RolePermissionFormMap | null, allowedPermissions?: RolePermissionFormMap): RolePermissionFormMap => {
  const sanitized = sanitizeRolePermissions(permissions)
  if (!allowedPermissions) return sanitized

  const next: RolePermissionFormMap = {}
  for (const item of PERMISSION_GROUPS.flatMap(group => group.actions)) {
    if (!isRolePermissionActionAllowed(item, allowedPermissions)) continue
    const current = sanitized[item.resource]?.[item.action]
    if (current === undefined) continue
    const limited = limitActionValue(item, current, allowedPermissions)
    if (limited === undefined) continue
    const allowedActions = next[item.resource] ??= {}
    allowedActions[item.action] = limited
  }
  return next
}

const scopeSchema = z.object({ scope: z.union([z.literal(0), z.literal(1), z.literal(2)]) })
const permissionValueSchema = z.union([z.boolean(), scopeSchema])
const resourcePermissionsSchema = z.record(z.string(), permissionValueSchema)
export const rolePermissionsSchema = z.preprocess(value => sanitizeRolePermissions(value as RolePermissionInput), z.record(z.string(), resourcePermissionsSchema))
