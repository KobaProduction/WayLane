import { z } from 'zod'

import { rolePermissionsSchema } from '@/entities/admin-role'

export const apiKeyFormSchema = z.object({
  admin_id: z.number().nullable().optional(),
  name: z.string().min(1, 'Name is required').max(128),
  note: z.string().max(512).optional(),
  permissions: rolePermissionsSchema,
  inherit_permissions: z.boolean().default(true),
  expire_date: z.union([z.date(), z.string(), z.number()]).nullable().optional(),
  status: z.enum(['active', 'disabled']).optional(),
})

export type ApiKeyFormValuesInput = z.input<typeof apiKeyFormSchema>
export type ApiKeyFormValues = z.infer<typeof apiKeyFormSchema>

export const apiKeyFormDefaultValues: ApiKeyFormValuesInput = {
  admin_id: null,
  name: '',
  note: '',
  permissions: {},
  inherit_permissions: true,
  expire_date: null,
  status: 'active',
}
