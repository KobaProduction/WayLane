import { z } from 'zod'
import { normalizeRoleLimit, roleLimitsFromApi } from '@/entities/admin-role'
import { passwordValidation } from '@/entities/administrator'
import { customVariablesSchema } from '@/entities/subscription'

export const adminStatusEditEnum = z.enum(['active', 'disabled'])

function addPasswordIssue(ctx: z.RefinementCtx, path: 'password' | 'passwordConfirm', message: string) {
  ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: [path] })
}

function validateAdminPassword(data: { username: string; password?: string; passwordConfirm?: string }, ctx: z.RefinementCtx) {
  if (!data.password && data.username) return
  if (!data.password) {
    addPasswordIssue(ctx, 'password', 'Password is required')
    return
  }
  const password = passwordValidation.safeParse(data.password)
  if (!password.success) {
    addPasswordIssue(ctx, 'password', password.error.errors[0].message)
    return
  }
  if (data.password !== data.passwordConfirm) addPasswordIssue(ctx, 'passwordConfirm', 'Passwords do not match')
}

export const adminFormSchema = z
  .object({
    username: z.string().min(1, 'Username is required'),
    password: z.string().optional(),
    passwordConfirm: z.string().optional(),
    role_id: z.number().min(1, 'Role is required'),
    status: adminStatusEditEnum.optional(),
    data_limit: z.union([z.literal('').transform(() => null), z.null(), z.coerce.number().min(0)]).optional(),
    is_disabled: z.boolean().optional(),
    sub_domain: z.string().optional(),
    sub_template: z.string().optional(),
    support_url: z.string().optional(),
    profile_title: z.string().optional(),
    custom_variables: customVariablesSchema,
    note: z.string().optional(),
    notification_enable: z
      .object({
        create: z.boolean().optional(),
        modify: z.boolean().optional(),
        delete: z.boolean().optional(),
        status_change: z.boolean().optional(),
        reset_data_usage: z.boolean().optional(),
        data_reset_by_next: z.boolean().optional(),
        subscription_revoked: z.boolean().optional(),
      })
      .optional(),
    permission_overrides: z
      .object({
        max_users: z.union([z.literal('').transform(() => null), z.null(), z.coerce.number()]).optional(),
        data_limit_min: z.union([z.literal('').transform(() => null), z.null(), z.coerce.number()]).optional(),
        data_limit_max: z.union([z.literal('').transform(() => null), z.null(), z.coerce.number()]).optional(),
        expire_days_min: z.union([z.literal('').transform(() => null), z.null(), z.coerce.number()]).optional(),
        expire_days_max: z.union([z.literal('').transform(() => null), z.null(), z.coerce.number()]).optional(),
        min_hwid_per_user: z.union([z.literal('').transform(() => null), z.null(), z.coerce.number()]).optional(),
        max_hwid_per_user: z.union([z.literal('').transform(() => null), z.null(), z.coerce.number()]).optional(),
        on_hold_timeout_days_min: z.union([z.literal('').transform(() => null), z.null(), z.coerce.number()]).optional(),
        on_hold_timeout_days_max: z.union([z.literal('').transform(() => null), z.null(), z.coerce.number()]).optional(),
      })
      .optional(),
  })
  .superRefine(validateAdminPassword)

export type AdminFormValuesInput = z.input<typeof adminFormSchema>
export type AdminFormValues = z.infer<typeof adminFormSchema>

export const normalizeDataLimit = (value: AdminFormValuesInput['data_limit']): number => {
  const normalized = normalizeRoleLimit(value)
  return normalized && normalized > 0 ? normalized : 0
}

export const adminNotifications = (enabled: boolean): Required<NonNullable<AdminFormValuesInput['notification_enable']>> => ({
  create: enabled,
  modify: enabled,
  delete: enabled,
  status_change: enabled,
  reset_data_usage: enabled,
  data_reset_by_next: enabled,
  subscription_revoked: enabled,
})

export const adminFormDefaultValues: Partial<AdminFormValuesInput> = {
  username: '',
  role_id: 3,
  password: '',
  passwordConfirm: '',
  status: 'active',
  data_limit: null,
  is_disabled: false,
  sub_domain: '',
  sub_template: '',
  support_url: '',
  profile_title: '',
  custom_variables: [],
  note: '',
  notification_enable: adminNotifications(true),
  permission_overrides: roleLimitsFromApi(),
}
