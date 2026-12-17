import { passwordValidation } from '@/entities/administrator'
import { z } from 'zod'

export type OwnerSetupMode = 'create' | 'upgrade' | 'reset' | 'delete'

const validateOwnerPassword = (password: string, ctx: z.RefinementCtx) => {
  const passwordResult = passwordValidation.safeParse(password)
  if (!passwordResult.success) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['password'],
      message: passwordResult.error.errors[0].message,
    })
    return false
  }
  return true
}

function addOwnerIssue(ctx: z.RefinementCtx, field: string, message: string) {
  ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message })
}

function validateOwnerPasswordFields(values: { password: string; passwordConfirm: string }, ctx: z.RefinementCtx) {
  if (!values.password) {
    addOwnerIssue(ctx, 'password', 'setup.passwordRequired')
    return
  }
  if (!validateOwnerPassword(values.password, ctx)) return
  if (values.password !== values.passwordConfirm) {
    addOwnerIssue(ctx, 'passwordConfirm', 'setup.passwordMismatch')
  }
}

export const ownerSetupSchema = z
  .object({
    mode: z.enum(['create', 'upgrade', 'reset', 'delete']),
    key: z.string().min(1, 'setup.keyRequired'),
    username: z.string(),
    password: z.string(),
    passwordConfirm: z.string(),
    deleteConfirm: z.string(),
  })
  .superRefine((values, ctx) => {
    if ((values.mode === 'create' || values.mode === 'upgrade') && !values.username.trim()) {
      addOwnerIssue(ctx, 'username', 'setup.usernameRequired')
    }
    if (values.mode === 'create' || values.mode === 'reset') validateOwnerPasswordFields(values, ctx)
    if (values.mode === 'delete' && values.deleteConfirm !== 'DELETE') {
      addOwnerIssue(ctx, 'deleteConfirm', 'setup.deleteConfirmRequired')
    }
  })

export type OwnerSetupSchema = z.infer<typeof ownerSetupSchema>

export const ownerSetupDefaults = (mode: OwnerSetupMode = 'create'): OwnerSetupSchema => ({
  mode,
  key: '',
  username: '',
  password: '',
  passwordConfirm: '',
  deleteConfirm: '',
})
