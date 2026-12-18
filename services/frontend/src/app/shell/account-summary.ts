import type { AdminDetails } from '@/shared/api/generated'

type EffectiveLimits = {
  dataLimit: number | null
  maxSubscriptions: number | null
}

export const getEffectiveLimits = (admin: AdminDetails | null): EffectiveLimits => {
  if (!admin) return { dataLimit: null, maxSubscriptions: null }
  const overrides = admin.permission_overrides ?? null
  const roleLimits = admin.role?.limits ?? null
  const maxSubscriptionsOverride = overrides?.max_users
  const maxSubscriptionsRole = roleLimits?.max_users
  const maxSubscriptions = maxSubscriptionsOverride != null ? maxSubscriptionsOverride : maxSubscriptionsRole != null ? maxSubscriptionsRole : null
  return {
    dataLimit: admin.data_limit ?? null,
    maxSubscriptions,
  }
}

export const isLimitActive = (limit: number | null | undefined): limit is number => typeof limit === 'number' && limit > 0

export const getProgressPct = (used: number, total: number) => {
  if (total <= 0) return 0
  return Math.min(100, Math.max(0, (used / total) * 100))
}
