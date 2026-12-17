import { z } from 'zod'

export const webhookSettingsSchema = z.object({
  enable: z.boolean().default(false),
  webhooks: z
    .array(
      z.object({
        url: z.string().url('Please enter a valid URL'),
        secret: z.string().min(1, 'Secret is required'),
      }),
    )
    .default([]),
  days_left: z.array(z.number().min(0).max(365)).default([]),
  usage_percent: z.array(z.number().min(1).max(100)).default([]),
  timeout: z.number().min(1).max(300).default(30),
  recurrent: z.number().min(1).max(24).default(3),
  proxy_url: z.string().url('Please enter a valid URL').optional().or(z.literal('')),
})

export type WebhookSettingsFormInput = z.input<typeof webhookSettingsSchema>
