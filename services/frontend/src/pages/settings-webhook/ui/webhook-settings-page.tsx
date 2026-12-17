import { useForm, useFieldArray, type UseFormReturn } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useTranslation } from 'react-i18next'
import { useEffect } from 'react'
import { FormSaveActions as SubscriptionFormActions } from '@/shared/ui/form-save-actions'
import { Button } from '@/shared/ui/button'
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { PasswordInput } from '@/shared/ui/password-input'
import { Switch } from '@/shared/ui/switch'
import { Card } from '@/shared/ui/card'
import { Badge } from '@/shared/ui/badge'
import { Skeleton } from '@/shared/ui/skeleton'
import { Webhook, Globe, Plus, Trash2, Clock, RotateCw, Target } from 'lucide-react'
import { useSettingsContext } from '@/entities/settings'
import { toast } from 'sonner'

// Webhook settings validation schema
import { webhookSettingsSchema, type WebhookSettingsFormInput } from '../model/form'

const webhookDefaults: WebhookSettingsFormInput = {
  enable: false, webhooks: [], days_left: [], usage_percent: [], timeout: 30, recurrent: 3, proxy_url: '',
}

type WebhookForm = UseFormReturn<WebhookSettingsFormInput>
type WebhookContext = ReturnType<typeof useSettingsContext>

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

function useWebhookSettingsForm(context: WebhookContext) {
  const { t } = useTranslation()
  const { settings, updateSettings } = context
  const form = useForm<WebhookSettingsFormInput>({
    resolver: zodResolver(webhookSettingsSchema), defaultValues: webhookDefaults,
  })
  useEffect(() => {
    if (settings?.webhook) form.reset(loadedWebhookSettings(settings.webhook))
  }, [settings, form])
  const handleCancel = () => {
    if (!settings?.webhook) return
    form.reset(loadedWebhookSettings(settings.webhook))
    toast.success(t('settings.webhook.cancelSuccess'))
  }
  return { form, handleCancel, onSubmit: submitWebhookSettings(updateSettings) }
}

function submitWebhookSettings(updateSettings: WebhookContext['updateSettings']) {
  return async (data: WebhookSettingsFormInput) => {
    try { await updateSettings(webhookSettingsPayload(data)) }
    catch { /* The parent settings session reports validation and save errors. */ }
  }
}

function useWebhookRows(form: WebhookForm) {
  const webhooks = useFieldArray({ control: form.control, name: 'webhooks' as any })
  const days = useFieldArray({ control: form.control, name: 'days_left' as any })
  const usage = useFieldArray({ control: form.control, name: 'usage_percent' as any })
  return {
    webhookFields: webhooks.fields, removeWebhook: webhooks.remove, addWebhook: () => webhooks.append({ url: '', secret: '' }),
    daysLeftFields: days.fields, removeDaysLeft: days.remove, addDaysLeft: () => days.append(7 as any),
    usagePercentFields: usage.fields, removeUsagePercent: usage.remove, addUsagePercent: () => usage.append(80 as any),
  }
}

type WebhookRows = ReturnType<typeof useWebhookRows>

function WebhookGeneralFields({ form, enableWebhook }: { form: WebhookForm; enableWebhook: boolean | undefined }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <h3 className="text-base font-semibold sm:text-lg">{t('settings.webhook.general.title')}</h3>
        <p className="text-muted-foreground text-xs sm:text-sm">{t('settings.webhook.general.description')}</p>
      </div>

      {/* Enable Webhook */}
      <FormField
        control={form.control}
        name="enable"
        render={({ field }) => (
          <FormItem className="bg-card hover:bg-accent/50 flex flex-row items-center justify-between space-y-0 gap-x-3 rounded-lg border p-3 transition-colors sm:p-4">
            <div className="space-y-0.5">
              <FormLabel className="flex cursor-pointer items-center gap-2 text-xs font-medium sm:text-sm">
                <Webhook className="h-4 w-4" />
                {t('settings.webhook.general.enable')}
              </FormLabel>
              <FormDescription className="text-muted-foreground text-xs sm:text-sm">{t('settings.webhook.general.enableDescription')}</FormDescription>
            </div>
            <FormControl>
              <Switch checked={field.value} onCheckedChange={field.onChange} />
            </FormControl>
          </FormItem>
        )}
      />

      {/* Configuration Fields - Only show when Webhook is enabled */}
      {enableWebhook && (
        <div className="grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-2">
          <FormField
            control={form.control}
            name="timeout"
            render={({ field }) => (
              <FormItem className="space-y-2">
                <FormLabel className="flex items-center gap-2 text-xs font-medium sm:text-sm">
                  <Clock className="h-4 w-4" />
                  {t('settings.webhook.general.timeout')}
                </FormLabel>
                <FormControl>
                  <Input type="number" min="1" max="300" placeholder="30" {...field} onChange={e => field.onChange(parseInt(e.target.value) || 30)} className="text-xs sm:text-sm" />
                </FormControl>
                <FormDescription className="text-muted-foreground text-xs sm:text-sm">{t('settings.webhook.general.timeoutDescription')}</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="recurrent"
            render={({ field }) => (
              <FormItem className="space-y-2">
                <FormLabel className="flex items-center gap-2 text-xs font-medium sm:text-sm">
                  <RotateCw className="h-4 w-4" />
                  {t('settings.webhook.general.recurrent')}
                </FormLabel>
                <FormControl>
                  <Input type="number" min="1" max="24" placeholder="3" {...field} onChange={e => field.onChange(parseInt(e.target.value) || 3)} className="text-xs sm:text-sm" />
                </FormControl>
                <FormDescription className="text-muted-foreground text-xs sm:text-sm">{t('settings.webhook.general.recurrentDescription')}</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="proxy_url"
            render={({ field }) => (
              <FormItem className="space-y-2 lg:col-span-2">
                <FormLabel className="flex items-center gap-2 text-xs font-medium sm:text-sm">
                  <Globe className="h-4 w-4" />
                  {t('settings.webhook.general.proxyUrl')}
                </FormLabel>
                <FormControl>
                  <Input type="url" placeholder="http://proxy.example.com:8080" {...field} className="text-xs sm:text-sm" />
                </FormControl>
                <FormDescription className="text-muted-foreground text-xs sm:text-sm">{t('settings.webhook.general.proxyUrlDescription')}</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
      )}
    </div>
  )
}

function WebhookListRow({ form, index, removeWebhook }: { form: WebhookForm; index: number; removeWebhook: WebhookRows['removeWebhook'] }) {
  const { t } = useTranslation()
  return (
    <Card className="p-3 sm:p-4">
      <div className="mb-3 flex items-start justify-between sm:mb-4">
        <div className="flex items-center gap-2">
          <Target className="text-muted-foreground h-4 w-4" />
          <span className="text-xs font-medium sm:text-sm">
            {t('settings.webhook.webhooks.webhook')} #{index + 1}
          </span>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={() => removeWebhook(index)} className="h-7 w-7 p-0 text-red-500 hover:bg-red-50 hover:text-red-700 sm:h-8 sm:w-8">
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-2">
        <FormField
          control={form.control}
          name={`webhooks.${index}.url`}
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-xs font-medium sm:text-sm">{t('settings.webhook.webhooks.url')} *</FormLabel>
              <FormControl>
                <Input type="url" placeholder="https://example.com/webhook" {...field} className="text-xs sm:text-sm" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name={`webhooks.${index}.secret`}
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-xs font-medium sm:text-sm">{t('settings.webhook.webhooks.secret')} *</FormLabel>
              <FormControl>
                <PasswordInput placeholder={t('settings.webhook.webhooks.secretPlaceholder')} {...field} className="text-xs sm:text-sm" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
    </Card>
  )
}

function WebhookList({ form, rows: { webhookFields, addWebhook, removeWebhook } }: { form: WebhookForm; rows: WebhookRows }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-2">
          <h3 className="text-base font-semibold sm:text-lg">{t('settings.webhook.webhooks.title')}</h3>
          <p className="text-muted-foreground text-xs sm:text-sm">{t('settings.webhook.webhooks.description')}</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={addWebhook} className="flex w-full items-center justify-center gap-2 sm:w-auto">
          <Plus className="h-4 w-4" />
          {t('settings.webhook.webhooks.add')}
        </Button>
      </div>

      <div className="space-y-3 sm:space-y-4">
        {webhookFields.map((field, index) => (
          <WebhookListRow key={field.id} form={form} index={index} removeWebhook={removeWebhook} />
        ))}

        {webhookFields.length === 0 && (
          <Card className="border-dashed p-4 text-center sm:p-6">
            <Target className="text-muted-foreground mx-auto mb-2 h-8 w-8" />
            <p className="text-muted-foreground mb-3 text-xs sm:mb-4 sm:text-sm">{t('settings.webhook.webhooks.empty')}</p>
            <Button type="button" variant="outline" size="sm" onClick={addWebhook} className="flex w-full items-center justify-center gap-2 sm:w-auto">
              <Plus className="h-4 w-4" />
              {t('settings.webhook.webhooks.addFirst')}
            </Button>
          </Card>
        )}
      </div>
    </div>
  )
}

function NotificationThresholds({ form, rows }: { form: WebhookForm; rows: WebhookRows }) {
  const { t } = useTranslation()
  const { daysLeftFields, addDaysLeft, removeDaysLeft, usagePercentFields, addUsagePercent, removeUsagePercent } = rows
  return (
    <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-2">
      {/* Days Left Notifications */}
      <div className="space-y-3 sm:space-y-4">
        <div className="flex items-center justify-between">
          <div className="space-y-1">
            <h4 className="text-xs font-medium sm:text-sm">{t('settings.webhook.triggers.daysLeft.title')}</h4>
            <p className="text-muted-foreground text-xs sm:text-sm">{t('settings.webhook.triggers.daysLeft.description')}</p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={addDaysLeft}>
            <Plus className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex flex-wrap gap-2">
          {daysLeftFields.map((field, index) => (
            <div key={field.id} className="flex items-center gap-1">
              <FormField
                control={form.control}
                name={`days_left.${index}`}
                render={({ field }) => (
                  <FormItem>
                    <FormControl>
                      <Input type="number" min="0" max="365" className="h-8 w-16 text-xs" {...field} onChange={e => field.onChange(parseInt(e.target.value) || 0)} />
                    </FormControl>
                  </FormItem>
                )}
              />
              <Button type="button" variant="ghost" size="sm" onClick={() => removeDaysLeft(index)} className="h-8 w-8 p-0 text-red-500 hover:text-red-700">
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          ))}
          {daysLeftFields.length === 0 && (
            <Badge variant="outline" className="text-xs">
              {t('settings.webhook.triggers.daysLeft.empty')}
            </Badge>
          )}
        </div>
      </div>

      {/* Usage Percent Notifications */}
      <div className="space-y-3 sm:space-y-4">
        <div className="flex items-center justify-between">
          <div className="space-y-1">
            <h4 className="text-xs font-medium sm:text-sm">{t('settings.webhook.triggers.usagePercent.title')}</h4>
            <p className="text-muted-foreground text-xs sm:text-sm">{t('settings.webhook.triggers.usagePercent.description')}</p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={addUsagePercent}>
            <Plus className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex flex-wrap gap-2">
          {usagePercentFields.map((field, index) => (
            <div key={field.id} className="flex items-center gap-1">
              <FormField
                control={form.control}
                name={`usage_percent.${index}`}
                render={({ field }) => (
                  <FormItem>
                    <FormControl>
                      <Input type="number" min="1" max="100" className="h-8 w-16 text-xs" {...field} onChange={e => field.onChange(parseInt(e.target.value) || 1)} />
                    </FormControl>
                  </FormItem>
                )}
              />
              <span className="text-muted-foreground text-xs">%</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => removeUsagePercent(index)} className="h-8 w-8 p-0 text-red-500 hover:text-red-700">
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          ))}
          {usagePercentFields.length === 0 && (
            <Badge variant="outline" className="text-xs">
              {t('settings.webhook.triggers.usagePercent.empty')}
            </Badge>
          )}
        </div>
      </div>
    </div>
  )
}

function WebhookSettingsSkeleton() {
  return (
    <div className="w-full p-4 sm:py-6 lg:py-8">
      <div className="space-y-6 sm:space-y-8 lg:space-y-10">
        {/* General Settings Skeleton */}
        <div className="space-y-4">
          <div className="space-y-2">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-4 w-96" />
          </div>
          <Skeleton className="h-16" />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {[...Array(4)].map((_, i) => (
              <div key={i} className="space-y-2">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-10" />
                <Skeleton className="h-3 w-64" />
              </div>
            ))}
          </div>
        </div>

        {/* Action Buttons Skeleton */}
        <div className="flex flex-col gap-3 pt-4 sm:flex-row sm:gap-4">
          <div className="flex-1"></div>
          <div className="flex flex-col gap-3 sm:shrink-0 sm:flex-row sm:gap-4">
            <Skeleton className="h-10 w-24" />
            <Skeleton className="h-10 w-20" />
          </div>
        </div>
      </div>
    </div>
  )
}

export default function WebhookSettings() {
  const context = useSettingsContext()
  const { form, handleCancel, onSubmit } = useWebhookSettingsForm(context)
  const rows = useWebhookRows(form)
  const enableWebhook = form.watch('enable')
  if (context.isLoading) return <WebhookSettingsSkeleton />
  if (context.error) {
    return (
      <div className="flex min-h-[400px] items-center justify-center p-4 sm:py-6 lg:py-8">
        <div className="space-y-3 text-center">
          <div className="text-lg text-red-500">⚠️</div>
          <p className="text-sm text-red-500">Error loading settings</p>
        </div>
      </div>
    )
  }
  return (
    <div className="flex min-h-[calc(100vh-200px)] w-full flex-col">
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="flex flex-1 flex-col p-4 sm:py-6 lg:py-8">
          <div className="flex-1 space-y-6 sm:space-y-8 lg:space-y-10">
            <WebhookGeneralFields form={form} enableWebhook={enableWebhook} />
            {enableWebhook && <WebhookList form={form} rows={rows} />}
            {enableWebhook && <NotificationThresholds form={form} rows={rows} />}
          </div>
          <SubscriptionFormActions onCancel={handleCancel} isSaving={context.isSaving} />
        </form>
      </Form>
    </div>
  )
}
