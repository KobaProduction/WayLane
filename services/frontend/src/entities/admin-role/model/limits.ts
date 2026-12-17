import type { RoleLimits } from '@/shared/api/generated'

const SECONDS_PER_DAY = 86_400

export const normalizeRoleLimit = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const secondsToDays = (value?: number | null) => (value == null ? null : Math.round(value / SECONDS_PER_DAY))

const daysToSeconds = (value: unknown) => {
  const days = normalizeRoleLimit(value)
  return days == null ? null : Math.round(days * SECONDS_PER_DAY)
}

export const roleLimitsFromApi = (limits?: RoleLimits | null) => ({
  max_users: limits?.max_users ?? null,
  data_limit_min: limits?.data_limit_min ?? null,
  data_limit_max: limits?.data_limit_max ?? null,
  expire_days_min: secondsToDays(limits?.expire_min),
  expire_days_max: secondsToDays(limits?.expire_max),
  min_hwid_per_user: limits?.min_hwid_per_user ?? null,
  max_hwid_per_user: limits?.max_hwid_per_user ?? null,
  on_hold_timeout_days_min: secondsToDays(limits?.on_hold_timeout_min),
  on_hold_timeout_days_max: secondsToDays(limits?.on_hold_timeout_max),
})

export type RoleLimitField = keyof ReturnType<typeof roleLimitsFromApi>
type LimitInputs = Partial<Record<RoleLimitField, unknown>>

export const roleLimitsToApi = (values: LimitInputs | null | undefined, target: 'role' | 'overrides'): RoleLimits => {
  const limits: Required<RoleLimits> = {
    max_users: normalizeRoleLimit(values?.max_users),
    data_limit_min: normalizeRoleLimit(values?.data_limit_min),
    data_limit_max: normalizeRoleLimit(values?.data_limit_max),
    expire_min: daysToSeconds(values?.expire_days_min),
    expire_max: daysToSeconds(values?.expire_days_max),
    min_hwid_per_user: normalizeRoleLimit(values?.min_hwid_per_user),
    max_hwid_per_user: normalizeRoleLimit(values?.max_hwid_per_user),
    on_hold_timeout_min: daysToSeconds(values?.on_hold_timeout_days_min),
    on_hold_timeout_max: daysToSeconds(values?.on_hold_timeout_days_max),
  }

  // Explicit null clears an administrator override. A role omits inherited limits.
  return target === 'overrides' ? limits : Object.fromEntries(Object.entries(limits).filter(([, value]) => value != null))
}
