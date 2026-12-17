import { z } from 'zod'

export const builtInVariableKeys = [
  'SERVER_IP',
  'SERVER_IPV6',
  'SUBSCRIPTION_UUID',
  'DATA_USAGE',
  'DATA_LIMIT',
  'DATA_LEFT',
  'DAYS_LEFT',
  'EXPIRE_DATE',
  'JALALI_EXPIRE_DATE',
  'TIME_LEFT',
  'STATUS_EMOJI',
  'USAGE_PERCENTAGE',
  'ADMIN_USERNAME',
  'PROFILE_TITLE',
  'PROTOCOL',
  'TRANSPORT',
  'URL',
  'FORMAT',
] as const

export const customVariableSchema = z.object({
  key: z
    .string()
    .max(64, 'Variable key must be 64 characters or less')
    .regex(/^$|^[A-Z][A-Z0-9_]*$/, 'Use uppercase letters, numbers, and underscores')
    .default(''),
  value: z.string().max(512, 'Variable value must be 512 characters or less').default(''),
})

function addVariableIssue(ctx: z.RefinementCtx, index: number, message: string) {
  ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index, 'key'], message })
}

export const customVariablesSchema = z
  .array(customVariableSchema)
  .default([])
  .superRefine((variables, ctx) => {
    const seen = new Set<string>()
    for (const [index, variable] of variables.entries()) {
      if (!variable.key) continue
      if ((builtInVariableKeys as readonly string[]).includes(variable.key)) {
        addVariableIssue(ctx, index, 'Custom variable conflicts with a built-in variable')
      }
      if (seen.has(variable.key)) addVariableIssue(ctx, index, 'Duplicate custom variable')
      seen.add(variable.key)
    }
  })

export const normalizeCustomVariablesForPayload = (variables?: { key?: string; value?: string }[] | null) =>
  (variables || [])
    .map(variable => ({
      key: variable.key?.trim() || '',
      value: variable.value?.trim() || '',
    }))
    .filter(variable => variable.key)
