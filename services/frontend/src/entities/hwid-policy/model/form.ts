import { z } from 'zod'

export const hwidSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    forced: z.boolean().default(false),
    require_hwid_for_manual_sub: z.boolean().default(false),
    wireguard_device_limit: z.number().int().min(1).default(4),
    fallback_limit: z.number().min(0).default(0),
    min_limit: z.number().min(0).default(0),
    max_limit: z.number().min(0).default(0),
  })
  .superRefine((data, ctx) => {
    if (data.max_limit > 0 && data.min_limit > data.max_limit) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'settings.hwid.validation.minMax',
        path: ['min_limit'],
      })
    }
  })

export type HwidSettingsFormInput = z.input<typeof hwidSettingsSchema>

export const defaultValues: HwidSettingsFormInput = {
  enabled: false,
  forced: false,
  require_hwid_for_manual_sub: false,
  wireguard_device_limit: 4,
  fallback_limit: 0,
  min_limit: 0,
  max_limit: 0,
}

export const toDeviceLimit = (value: unknown): number => {
  const numericValue = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : 0
  if (!Number.isFinite(numericValue) || numericValue <= 0) return 0
  return Math.floor(numericValue)
}
