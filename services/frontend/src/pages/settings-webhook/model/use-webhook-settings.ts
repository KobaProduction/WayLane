import { useEffect } from 'react'
import { useForm, useWatch, type UseFormReturn } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import type { SettingsContextValue } from '@/entities/settings'
import { webhookSettingsSchema, type WebhookSettingsFormInput } from './form'

const webhookDefaults: WebhookSettingsFormInput = {
  enable: false, webhooks: [], days_left: [], usage_percent: [], timeout: 30, recurrent: 3, proxy_url: '',
}

export type WebhookForm = UseFormReturn<WebhookSettingsFormInput>
type WebhookContext = SettingsContextValue

function loadedWebhookSettings(webhook: NonNullable<WebhookContext['settings']['webhook']>): WebhookSettingsFormInput {
  return {
    enable: webhook.enable || false,
    webhooks: webhook.webhooks || [],
    days_left: webhook.days_left || [],
    usage_percent: webhook.usage_percent || [],
    timeout: webhook.timeout || 30,
    recurrent: webhook.recurrent || 3,
    proxy_url: webhook.proxy_url || '',
  }
}

function webhookSettingsPayload(data: WebhookSettingsFormInput) {
  return {
    webhook: {
      ...data,
      enable: data.enable ?? false,
      days_left: data.days_left ?? [],
      usage_percent: data.usage_percent ?? [],
      timeout: data.timeout ?? 30,
      recurrent: data.recurrent ?? 3,
      proxy_url: data.proxy_url?.trim() || undefined,
      webhooks: (data.webhooks ?? []).map(webhook => ({ url: webhook.url.trim(), secret: webhook.secret.trim() })),
    },
  }
}

function webhookSaveHandler(form: WebhookForm, updateSettings: WebhookContext['updateSettings']) {
  return async (data: WebhookSettingsFormInput) => {
    try {
      await updateSettings(webhookSettingsPayload(data))
      form.reset(form.getValues())
    } catch { /* The parent settings session reports validation and save errors. */ }
  }
}

export function useWebhookSettingsForm(context: WebhookContext) {
  const { settings, updateSettings } = context
  const form = useForm<WebhookSettingsFormInput>({
    resolver: zodResolver(webhookSettingsSchema), defaultValues: webhookDefaults,
  })
  const { isDirty: dirty } = form.formState
  useEffect(() => {
    if (settings?.webhook && !dirty) form.reset(loadedWebhookSettings(settings.webhook))
  }, [settings, form, dirty])
  const handleCancel = () => {
    if (settings?.webhook) form.reset(loadedWebhookSettings(settings.webhook))
  }
  return { form, dirty, handleCancel, onSubmit: webhookSaveHandler(form, updateSettings) }
}

export function useWebhookToggles(form: WebhookForm) {
  return {
    enableWebhook: useWatch({ control: form.control, name: 'enable' }),
    daysLeft: useWatch({ control: form.control, name: 'days_left' }) || [],
    usagePercent: useWatch({ control: form.control, name: 'usage_percent' }) || [],
  }
}
