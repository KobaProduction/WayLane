import type { AdminRoleResponse } from '@/shared/api/generated'

export const BUILT_IN_ROLE_IDS = new Set([1, 2, 3])

export const isProtectedRole = (role: AdminRoleResponse) => role.is_owner || BUILT_IN_ROLE_IDS.has(role.id)

export const isReadOnlyRole = (role: AdminRoleResponse) => role.is_owner
