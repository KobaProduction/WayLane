import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'

import { cn } from '@/shared/lib/utils'

import {
  countEnabledPermissions,
  getRolePermissionAllowedScope,
  getRolePermissionScopeLimit,
  isRolePermissionActionAllowed,
  limitRolePermissionsToAllowed,
  PERMISSION_GROUPS,
  PermissionAction,
  PermissionGroup,
  RolePermissionFormValue,
  RolePermissionFormMap,
  RoleScope,
} from '../model/permissions'

interface PermissionEditorProps {
  permissions?: RolePermissionFormMap
  onPermissionsChange: (permissions: RolePermissionFormMap) => void
  className?: string
  allowedPermissions?: RolePermissionFormMap
}

export function PermissionCountBadge({ permissions }: { permissions?: RolePermissionFormMap | null }) {
  const { t } = useTranslation()
  const total = useMemo(() => countEnabledPermissions(permissions), [permissions])

  if (!total) return null
  return (
    <Badge variant="secondary" className="ms-2 shrink-0 text-[10px]">
      {t('adminRoles.permissionCount', { count: total, defaultValue: '{{count}} permissions' })}
    </Badge>
  )
}

export function PermissionEditor({ permissions, onPermissionsChange, className, allowedPermissions }: PermissionEditorProps) {
  const { t } = useTranslation()

  const visibleGroups = useMemo(
    () =>
      PERMISSION_GROUPS.map(group => ({
        ...group,
        actions: group.actions.filter(item => isRolePermissionActionAllowed(item, allowedPermissions)),
      })).filter(group => group.actions.length > 0),
    [allowedPermissions]
  )

  const setPermission = (item: PermissionAction, value: boolean | { scope: RoleScope }) => {
    const next: RolePermissionFormMap = { ...(permissions || {}) }
    const nextValue = item.scoped && typeof value === 'object'
      ? { scope: Math.min(value.scope, getRolePermissionAllowedScope(item, allowedPermissions)) as RoleScope }
      : value
    next[item.resource] = { ...(next[item.resource] || {}), [item.action]: nextValue }
    onPermissionsChange(limitRolePermissionsToAllowed(next, allowedPermissions))
  }

  const setGroupAll = (group: { actions: PermissionAction[] }, mode: 'all' | 'none') => {
    const next: RolePermissionFormMap = { ...(permissions || {}) }
    for (const item of group.actions) {
      const inner = { ...(next[item.resource] || {}) }
      if (item.scoped) inner[item.action] = { scope: mode === 'all' ? getRolePermissionAllowedScope(item, allowedPermissions) : 0 }
      else inner[item.action] = mode === 'all'
      next[item.resource] = inner
    }
    onPermissionsChange(limitRolePermissionsToAllowed(next, allowedPermissions))
  }

  return (
    <div className={cn('space-y-3', className)}>
      <p className="text-muted-foreground text-xs">{t('adminRoles.roleFormHint', { defaultValue: 'Scoped actions use none, own, or all. Other actions are boolean toggles.' })}</p>
      {visibleGroups.length === 0 && (
        <div className="bg-muted/40 text-muted-foreground rounded-md border border-dashed px-3 py-2 text-xs">
          {t('adminRoles.noAvailablePermissions', { defaultValue: 'No permissions available.' })}
        </div>
      )}
      {visibleGroups.map(group => <PermissionGroupPanel
        key={group.labelKey} group={group} permissions={permissions} allowedPermissions={allowedPermissions}
        onUpdate={setPermission} onSetGroup={setGroupAll}
      />)}
    </div>
  )
}

interface PermissionGroupPanelProps {
  group: PermissionGroup
  permissions?: RolePermissionFormMap
  allowedPermissions?: RolePermissionFormMap
  onUpdate: (item: PermissionAction, value: RolePermissionFormValue) => void
  onSetGroup: (group: PermissionGroup, mode: 'all' | 'none') => void
}

function hasResourceCollisions(actions: PermissionAction[]) {
  return actions.some(item => actions.some(other => other !== item && other.action === item.action && other.resource !== item.resource))
}

function PermissionGroupPanel({ group, permissions, allowedPermissions, onUpdate, onSetGroup }: PermissionGroupPanelProps) {
  const { t } = useTranslation()
  const enabled = group.actions.filter(item => getRolePermissionScopeLimit(permissions?.[item.resource]?.[item.action]) > 0).length
  const showResourcePrefix = hasResourceCollisions(group.actions)
  return (
    <div className="bg-background rounded-md border">
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-sm font-medium">{t(`adminRoles.groups.${group.labelKey}`)}</span>
          <span className="text-muted-foreground text-[10px]">{enabled}/{group.actions.length}</span>
        </div>
        <div className="flex items-center gap-1">
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onSetGroup(group, 'all')}>
            {t('selectAll', { defaultValue: 'Select all' })}
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onSetGroup(group, 'none')}>
            {t('deselectAll', { defaultValue: 'Clear' })}
          </Button>
        </div>
      </div>
      <div className="grid gap-2 p-2 sm:grid-cols-2">
        {group.actions.map(item => <PermissionActionControl
          key={`${item.resource}.${item.action}`}
          item={item} current={permissions?.[item.resource]?.[item.action]}
          maxScope={getRolePermissionAllowedScope(item, allowedPermissions)}
          showResourcePrefix={showResourcePrefix} onUpdate={onUpdate}
        />)}
      </div>
    </div>
  )
}

interface PermissionActionControlProps {
  item: PermissionAction
  current?: RolePermissionFormValue
  maxScope: RoleScope
  showResourcePrefix: boolean
  onUpdate: PermissionGroupPanelProps['onUpdate']
}

function permissionActionLabel(item: PermissionAction, showResourcePrefix: boolean, t: ReturnType<typeof useTranslation>['t']) {
  const action = t(`adminRoles.actions.${item.resource}.${item.action}`, {
    defaultValue: t(`adminRoles.actions.common.${item.action}`, { defaultValue: humanizeKey(item.action) }),
  })
  if (!showResourcePrefix) return action
  const resource = t(`adminRoles.resources.${item.resource}`, { defaultValue: humanizeKey(item.resource) })
  return `${resource} - ${action}`
}

function PermissionActionControl({ item, current, maxScope, showResourcePrefix, onUpdate }: PermissionActionControlProps) {
  const { t } = useTranslation()
  const currentScope = current && typeof current === 'object' ? Number(current.scope) : current === true ? 2 : 0
  return (
    <div className="bg-muted/40 flex min-h-10 items-center justify-between gap-3 rounded-md px-3 py-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-xs font-medium">{permissionActionLabel(item, showResourcePrefix, t)}</span>
        {item.scoped && <span className="text-muted-foreground text-[10px]">{t('adminRoles.scopedBadge', { defaultValue: 'Scoped' })}</span>}
      </div>
      {item.scoped ? (
        <Select value={String(Math.min(currentScope, maxScope))} onValueChange={next => onUpdate(item, { scope: Number(next) as RoleScope })}>
          <SelectTrigger className="h-8 w-28"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="0">{t('adminRoles.scopes.none', { defaultValue: 'None' })}</SelectItem>
            {maxScope >= 1 && <SelectItem value="1">{t('adminRoles.scopes.own', { defaultValue: 'Own' })}</SelectItem>}
            {maxScope >= 2 && <SelectItem value="2">{t('adminRoles.scopes.all', { defaultValue: 'All' })}</SelectItem>}
          </SelectContent>
        </Select>
      ) : <Switch checked={current === true} onCheckedChange={checked => onUpdate(item, checked)} />}
    </div>
  )
}

function humanizeKey(key: string) {
  return key.replace(/_/g, ' ').replace(/\b\w/g, char => char.toUpperCase())
}
