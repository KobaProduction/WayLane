import type { UseFormReturn } from 'react-hook-form'
import { z } from 'zod'
import type { AdminRoleResponse, HWIDSettings, RoleAccess, RoleFeatures, RolePermissions } from '@/shared/api/generated'
import { roleLimitsFromApi, roleLimitsToApi, rolePermissionsSchema, sanitizeRolePermissions, type RolePermissionInput } from '@/entities/admin-role'

export type RoleHwidPolicy = HWIDSettings

export type HwidMode = 'disabled' | 'use_global' | 'override'

export const FEATURE_KEYS: Array<keyof RoleFeatures> = ['can_use_reset_strategy', 'can_use_next_plan']

const optionalNullableNumber = z.union([z.number(), z.string().transform(v => (v === '' ? null : Number(v)))]).nullable().optional()

const limitsSchema = z.object({
  max_users: optionalNullableNumber,
  data_limit_min: optionalNullableNumber,
  data_limit_max: optionalNullableNumber,
  expire_days_min: optionalNullableNumber,
  expire_days_max: optionalNullableNumber,
  min_hwid_per_user: optionalNullableNumber,
  max_hwid_per_user: optionalNullableNumber,
  on_hold_timeout_days_min: optionalNullableNumber,
  on_hold_timeout_days_max: optionalNullableNumber,
})

const featuresSchema = z.object({
  can_use_reset_strategy: z.boolean(),
  can_use_next_plan: z.boolean(),
})

const accessSchema = z.object({
  require_template: z.boolean(),
  allowed_template_ids: z.array(z.number().int().positive()).nullable(),
  allowed_group_ids: z.array(z.number().int().positive()).nullable(),
})

const hwidPolicySchema = z
  .object({
    mode: z.enum(['disabled', 'use_global', 'override']),
    enabled: z.boolean(),
    forced: z.boolean(),
    fallback_limit: optionalNullableNumber,
    min_limit: optionalNullableNumber,
    max_limit: optionalNullableNumber,
  })
  .superRefine((data, ctx) => {
    if (data.min_limit != null && data.max_limit != null && data.max_limit > 0 && data.min_limit > data.max_limit) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'settings.hwid.validation.minMax',
        path: ['min_limit'],
      })
    }
  })

// Admin role form schema for validation and default values
export const adminRoleFormSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(64),
  permissions: rolePermissionsSchema,
  limits: limitsSchema,
  features: featuresSchema,
  access: accessSchema,
  hwid: hwidPolicySchema,
  disabled_when_limited: z.boolean(),
  disconnect_users_when_limited: z.boolean(),
  disconnect_users_when_disabled: z.boolean(),
})

export type AdminRoleFormValuesInput = z.input<typeof adminRoleFormSchema>
export type AdminRoleFormValues = z.infer<typeof adminRoleFormSchema>
export type AdminRoleForm = UseFormReturn<AdminRoleFormValuesInput, unknown, AdminRoleFormValues>

export const defaultAdminRoleFeatures = (): AdminRoleFormValues['features'] => ({
  can_use_reset_strategy: true,
  can_use_next_plan: true,
})

export const defaultAdminRoleAccess = (): AdminRoleFormValues['access'] => ({
  require_template: false,
  allowed_template_ids: null,
  allowed_group_ids: null,
})

export const defaultAdminRoleHwid = (): AdminRoleFormValues['hwid'] => ({
  mode: 'use_global',
  enabled: true,
  forced: false,
  fallback_limit: null,
  min_limit: null,
  max_limit: null,
})

export const adminRoleFormDefaultValues: AdminRoleFormValuesInput = {
  name: '',
  permissions: {},
  limits: roleLimitsFromApi(),
  features: defaultAdminRoleFeatures(),
  access: defaultAdminRoleAccess(),
  hwid: defaultAdminRoleHwid(),
  disabled_when_limited: false,
  disconnect_users_when_limited: true,
  disconnect_users_when_disabled: true,
}

function formHwidFromRole(hwid: AdminRoleResponse['hwid']): AdminRoleFormValues['hwid'] {
  return {
    mode: hwid?.mode ?? 'use_global',
    enabled: hwid?.enabled ?? true,
    forced: hwid?.forced ?? false,
    fallback_limit: hwid?.fallback_limit ?? null,
    min_limit: hwid?.min_limit ?? null,
    max_limit: hwid?.max_limit ?? null,
  }
}

export const adminRoleFormFromResponse = (role: AdminRoleResponse): AdminRoleFormValuesInput => ({
  name: role.name,
  permissions: sanitizeRolePermissions(role.permissions),
  limits: roleLimitsFromApi(role.limits),
  features: {
    can_use_reset_strategy: role.features?.can_use_reset_strategy ?? true,
    can_use_next_plan: role.features?.can_use_next_plan ?? true,
  },
  access: {
    require_template: role.access?.require_template ?? false,
    allowed_template_ids: role.access?.allowed_template_ids ?? null,
    allowed_group_ids: role.access?.allowed_group_ids ?? null,
  },
  hwid: formHwidFromRole(role.hwid),
  disabled_when_limited: role.disabled_when_limited ?? false,
  disconnect_users_when_limited: role.disconnect_users_when_limited ?? true,
  disconnect_users_when_disabled: role.disconnect_users_when_disabled ?? true,
})

function roleHwidPayload(hwid: AdminRoleFormValues['hwid']) {
  const override = hwid.mode === 'override'
  return {
    mode: hwid.mode,
    enabled: hwid.mode !== 'disabled',
    forced: override && hwid.forced,
    fallback_limit: override ? hwid.fallback_limit ?? null : null,
    min_limit: override ? hwid.min_limit ?? null : null,
    max_limit: override ? hwid.max_limit ?? null : null,
  }
}

function roleAccessPayload(access: AdminRoleFormValues['access']): RoleAccess {
  return {
    require_template: access.require_template,
    allowed_template_ids: access.allowed_template_ids?.length ? access.allowed_template_ids : null,
    allowed_group_ids: access.allowed_group_ids?.length ? access.allowed_group_ids : null,
  }
}

export const adminRoleFormToPayload = (values: AdminRoleFormValues) => ({
  name: values.name.trim(),
  permissions: sanitizeRolePermissions(values.permissions as RolePermissionInput) as RolePermissions,
  limits: roleLimitsToApi(values.limits, 'role'),
  features: values.features as RoleFeatures,
  access: roleAccessPayload(values.access),
  hwid: roleHwidPayload(values.hwid),
  disabled_when_limited: values.disabled_when_limited,
  disconnect_users_when_limited: values.disconnect_users_when_limited,
  disconnect_users_when_disabled: values.disconnect_users_when_disabled,
})
