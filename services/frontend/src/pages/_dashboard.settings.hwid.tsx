import { DecimalInput } from '@/components/common/decimal-input'
import { SubscriptionInfoHint } from '@/features/subscriptions/components/subscription-info-hint'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Switch } from '@/components/ui/switch'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMemo } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

const hwidSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    forced: z.boolean().default(false),
    require_hwid_for_manual_sub: z.boolean().default(false),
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

type HwidSettingsFormInput = z.input<typeof hwidSettingsSchema>

const defaultValues: HwidSettingsFormInput = {
  enabled: false,
  forced: false,
  require_hwid_for_manual_sub: false,
  fallback_limit: 0,
  min_limit: 0,
  max_limit: 0,
}

const toDeviceLimit = (value: unknown): number => {
  const numericValue = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : 0
  if (!Number.isFinite(numericValue) || numericValue <= 0) return 0
  return Math.floor(numericValue)
}

export function useDeviceForm(settings?: { hwid: import('@/service/api').HWIDSettings }) {
  const formValues = useMemo<HwidSettingsFormInput>(() => {
    const hwid = settings?.hwid
    if (!hwid) return defaultValues
    return {
      enabled: hwid.enabled ?? false,
      forced: hwid.forced ?? false,
      require_hwid_for_manual_sub: hwid.require_hwid_for_manual_sub ?? false,
      fallback_limit: toDeviceLimit(hwid.fallback_limit),
      min_limit: toDeviceLimit(hwid.min_limit),
      max_limit: toDeviceLimit(hwid.max_limit),
    }
  }, [settings?.hwid])

  const form = useForm<HwidSettingsFormInput>({
    resolver: zodResolver(hwidSettingsSchema),
    values: formValues,
  })

  return form
}

export default function HwidSettings({ form }: { form: ReturnType<typeof useDeviceForm> }) {
  const { t } = useTranslation()
  const hwidEnabled = form.watch('enabled')
  return (
    <Form {...form}>
      <div className="space-y-6">
        <section className="space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <h3 className="text-base font-semibold sm:text-lg">{t('settings.hwid.policy.title', { defaultValue: 'Device registration policy' })}</h3>
              <SubscriptionInfoHint content={t('settings.hwid.policy.description', { defaultValue: 'Control subscription access by registered hardware IDs.' })} />
            </div>
          </div>

          <div className="grid gap-3 lg:grid-cols-3">
            <FormField
              control={form.control}
              name="enabled"
              render={({ field }) => (
                <FormItem className="bg-card hover:bg-accent/50 flex flex-row items-center justify-between gap-4 space-y-0 rounded-md border p-3 transition-colors sm:p-4">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <FormLabel className="cursor-pointer text-sm font-medium">{t('settings.hwid.enabled.title', { defaultValue: 'Enable HWID checks' })}</FormLabel>
                    <SubscriptionInfoHint content={t('settings.hwid.enabled.description', { defaultValue: 'Register and enforce device IDs on subscription requests.' })} />
                  </div>
                  <FormControl>
                    <Switch checked={field.value} onCheckedChange={field.onChange} className="shrink-0" />
                  </FormControl>
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="forced"
              render={({ field }) => (
                <FormItem className="bg-card hover:bg-accent/50 flex flex-row items-center justify-between gap-4 space-y-0 rounded-md border p-3 transition-colors sm:p-4">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <FormLabel className="cursor-pointer text-sm font-medium">{t('settings.hwid.forced.title', { defaultValue: 'Require HWID header' })}</FormLabel>
                    <SubscriptionInfoHint content={t('settings.hwid.forced.description', { defaultValue: 'Reject subscription requests that do not send X-HWID.' })} />
                  </div>
                  <FormControl>
                    <Switch checked={field.value} onCheckedChange={field.onChange} disabled={!hwidEnabled} className="shrink-0" />
                  </FormControl>
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="require_hwid_for_manual_sub"
              render={({ field }) => (
                <FormItem className="bg-card hover:bg-accent/50 flex flex-row items-center justify-between gap-4 space-y-0 rounded-md border p-3 transition-colors sm:p-4">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <FormLabel className="cursor-pointer text-sm font-medium">{t('settings.hwid.manualSubscription.title', { defaultValue: 'Require HWID on the subscription page' })}</FormLabel>
                    <SubscriptionInfoHint
                      content={t('settings.hwid.manualSubscription.description', {
                        defaultValue: 'Apply device checks to configuration links and app imports on the subscription page.',
                      })}
                    />
                  </div>
                  <FormControl>
                    <Switch checked={field.value} onCheckedChange={field.onChange} disabled={!hwidEnabled} className="shrink-0" />
                  </FormControl>
                </FormItem>
              )}
            />
          </div>
        </section>

        <section className="space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <h3 className="text-base font-semibold sm:text-lg">{t('settings.hwid.limits.title', { defaultValue: 'Device limits' })}</h3>
              <SubscriptionInfoHint content={t('settings.hwid.limits.description', { defaultValue: 'Set the default device count and optional bounds for per-user HWID limits.' })} />
            </div>
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            <FormField
              control={form.control}
              name="fallback_limit"
              render={({ field }) => (
                <FormItem className="space-y-2">
                  <div className="flex items-center gap-2">
                    <FormLabel className="text-sm font-medium">{t('settings.hwid.fallbackLimit.title', { defaultValue: 'Fallback limit' })}</FormLabel>
                    <SubscriptionInfoHint content={t('settings.hwid.fallbackLimit.description', { defaultValue: 'Used when a user does not have an explicit HWID limit.' })} />
                  </div>
                  <FormControl>
                    <DecimalInput placeholder="0" value={field.value} emptyValue={0} zeroValue={0} normalizeDisplayValueOnBlur={Math.floor} onValueChange={value => field.onChange(value ?? 0)} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="min_limit"
              render={({ field }) => (
                <FormItem className="space-y-2">
                  <div className="flex items-center gap-2">
                    <FormLabel className="text-sm font-medium">{t('settings.hwid.minLimit.title', { defaultValue: 'Minimum limit' })}</FormLabel>
                    <SubscriptionInfoHint content={t('settings.hwid.minLimit.description', { defaultValue: 'Lower bound applied to per-user limits. Use 0 to disable.' })} />
                  </div>
                  <FormControl>
                    <DecimalInput placeholder="0" value={field.value} emptyValue={0} zeroValue={0} normalizeDisplayValueOnBlur={Math.floor} onValueChange={value => field.onChange(value ?? 0)} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="max_limit"
              render={({ field }) => (
                <FormItem className="space-y-2">
                  <FormLabel className="text-sm font-medium">{t('settings.hwid.maxLimit.title', { defaultValue: 'Maximum limit' })}</FormLabel>
                  <FormControl>
                    <DecimalInput placeholder="0" value={field.value} emptyValue={0} zeroValue={0} normalizeDisplayValueOnBlur={Math.floor} onValueChange={value => field.onChange(value ?? 0)} />
                  </FormControl>
                  <SubscriptionInfoHint content={t('settings.hwid.maxLimit.description', { defaultValue: 'Upper bound applied to per-user limits. Use 0 to disable.' })} />
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
        </section>
      </div>
    </Form>
  )
}
