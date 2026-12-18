import { z } from 'zod'
import { OnHoldTimeoutAction } from '@/shared/api/generated'

export const generalSettingsSchema = z.object({
  default_method: z.string().default(''),
  on_hold_timeout_action: z.nativeEnum(OnHoldTimeoutAction).default(OnHoldTimeoutAction.activate),
})

export type GeneralSettingsFormInput = z.input<typeof generalSettingsSchema>

export function generalSettingsPatch(data: GeneralSettingsFormInput, dirty: Partial<Record<keyof GeneralSettingsFormInput, boolean>>) {
  return {
    ...(dirty.default_method && data.default_method ? { default_method: data.default_method } : {}),
    ...(dirty.on_hold_timeout_action && data.on_hold_timeout_action ? { on_hold_timeout_action: data.on_hold_timeout_action } : {}),
  }
}
