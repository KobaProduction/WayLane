import type { RolePermissions } from '@/shared/api/generated'

export function countEnabledResources(permissions: RolePermissions | undefined): number {
  if (!permissions) return 0

  return Object.values(permissions).reduce((total, resource) => {
    if (!resource || typeof resource !== 'object') return total

    const hasEnabledPermission = Object.values(resource as Record<string, unknown>).some(value => {
      if (value === true) return true
      return !!value && typeof value === 'object' && Number((value as { scope?: unknown }).scope) > 0
    })

    return hasEnabledPermission ? total + 1 : total
  }, 0)
}
