import { z } from 'zod'
import { OnHoldTimeoutAction } from '@/shared/api/generated'

export const generalSettingsSchema = z.object({
  default_method: z.string().default(''),
  on_hold_timeout_action: z.nativeEnum(OnHoldTimeoutAction).default(OnHoldTimeoutAction.activate),
})

export type GeneralSettingsFormInput = z.input<typeof generalSettingsSchema>
