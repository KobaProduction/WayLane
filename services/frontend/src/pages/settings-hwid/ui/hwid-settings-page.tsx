import { DecimalInput } from '@/shared/ui/decimal-input'
import { FormSaveActions as SubscriptionFormActions } from '@/shared/ui/form-save-actions'
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Skeleton } from '@/shared/ui/skeleton'
import { Switch } from '@/shared/ui/switch'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMemo } from 'react'
import { useForm, type UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useSettingsContext } from '@/entities/settings'

import { hwidSettingsSchema, type HwidSettingsFormInput, defaultValues, toDeviceLimit } from '../model/form'

type HwidControl = UseFormReturn<HwidSettingsFormInput>['control']

interface HwidFieldCopy {
  title: string
  description: string
  control: HwidControl
}

function HwidPolicyToggle({ name, title, description, control, disabled }: HwidFieldCopy & {
  name: 'enabled' | 'forced' | 'require_hwid_for_manual_sub'
  disabled?: boolean
}) {
  return (
    <FormField control={control} name={name} render={({ field }) => (
      <FormItem className="bg-card hover:bg-accent/50 flex flex-row items-center justify-between gap-4 space-y-0 rounded-md border p-3 transition-colors sm:p-4">
        <div className="min-w-0 flex-1 space-y-1">
          <FormLabel className="cursor-pointer text-sm font-medium">{title}</FormLabel>
          <FormDescription className="text-xs leading-relaxed sm:text-sm">{description}</FormDescription>
        </div>
        <FormControl>
          <Switch checked={field.value} onCheckedChange={field.onChange} disabled={disabled} className="shrink-0" />
        </FormControl>
      </FormItem>
    )} />
  )
}

function HwidDeviceLimit({ name, title, description, control }: HwidFieldCopy & {
  name: 'fallback_limit' | 'min_limit' | 'max_limit'
}) {
  return (
    <FormField control={control} name={name} render={({ field }) => (
      <FormItem className="space-y-2">
        <FormLabel className="text-sm font-medium">{title}</FormLabel>
        <FormControl>
          <DecimalInput placeholder="0" value={field.value} emptyValue={0} zeroValue={0}
            normalizeDisplayValueOnBlur={Math.floor} onValueChange={value => field.onChange(value ?? 0)} />
        </FormControl>
        <FormDescription className="text-xs leading-relaxed sm:text-sm">{description}</FormDescription>
        <FormMessage />
      </FormItem>
    )} />
  )
}

function HwidPolicyFields({ form, hwidEnabled }: { form: UseFormReturn<HwidSettingsFormInput>; hwidEnabled: boolean | undefined }) {
  const { t } = useTranslation()
  return (
    <section className="space-y-4">
      <div className="space-y-1.5">
        <h3 className="text-base font-semibold sm:text-lg">{t('settings.hwid.policy.title', { defaultValue: 'Device registration policy' })}</h3>
        <p className="text-muted-foreground max-w-3xl text-xs leading-relaxed sm:text-sm">
          {t('settings.hwid.policy.description', { defaultValue: 'Control subscription access by registered hardware IDs.' })}
        </p>
      </div>
      <div className="grid gap-3 lg:grid-cols-3">
        <HwidPolicyToggle control={form.control} name="enabled"
          title={t('settings.hwid.enabled.title', { defaultValue: 'Enable HWID checks' })}
          description={t('settings.hwid.enabled.description', { defaultValue: 'Register and enforce device IDs on subscription requests.' })} />
        <HwidPolicyToggle control={form.control} name="forced" disabled={!hwidEnabled}
          title={t('settings.hwid.forced.title', { defaultValue: 'Require HWID header' })}
          description={t('settings.hwid.forced.description', { defaultValue: 'Reject subscription requests that do not send X-HWID.' })} />
        <HwidPolicyToggle control={form.control} name="require_hwid_for_manual_sub" disabled={!hwidEnabled}
          title={t('settings.hwid.manualSubscription.title', { defaultValue: 'Require HWID for manual subscriptions' })}
          description={t('settings.hwid.manualSubscription.description', {
            defaultValue: 'Apply HWID policy to manual subscription formats and hide config links on the subscription page.',
          })} />
      </div>
    </section>
  )
}

function HwidDeviceLimits({ form }: { form: UseFormReturn<HwidSettingsFormInput> }) {
  const { t } = useTranslation()
  return (
    <section className="space-y-4">
      <div className="space-y-1.5">
        <h3 className="text-base font-semibold sm:text-lg">{t('settings.hwid.limits.title', { defaultValue: 'Device limits' })}</h3>
        <p className="text-muted-foreground max-w-3xl text-xs leading-relaxed sm:text-sm">
          {t('settings.hwid.limits.description', { defaultValue: 'Set the default device count and optional bounds for per-user HWID limits.' })}
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <HwidDeviceLimit control={form.control} name="fallback_limit"
          title={t('settings.hwid.fallbackLimit.title', { defaultValue: 'Fallback limit' })}
          description={t('settings.hwid.fallbackLimit.description', { defaultValue: 'Used when a user does not have an explicit HWID limit.' })} />
        <HwidDeviceLimit control={form.control} name="min_limit"
          title={t('settings.hwid.minLimit.title', { defaultValue: 'Minimum limit' })}
          description={t('settings.hwid.minLimit.description', { defaultValue: 'Lower bound applied to per-user limits. Use 0 to disable.' })} />
        <HwidDeviceLimit control={form.control} name="max_limit"
          title={t('settings.hwid.maxLimit.title', { defaultValue: 'Maximum limit' })}
          description={t('settings.hwid.maxLimit.description', { defaultValue: 'Upper bound applied to per-user limits. Use 0 to disable.' })} />
      </div>
    </section>
  )
}

export default function HwidSettings() {
  const { t } = useTranslation()
  const { settings, isLoading, error, updateSettings, isSaving } = useSettingsContext()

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

  const onSubmit = async (data: HwidSettingsFormInput) => {
    try {
      await updateSettings({
        hwid: {
          enabled: data.enabled,
          forced: data.enabled ? data.forced : false,
          require_hwid_for_manual_sub: data.enabled ? data.require_hwid_for_manual_sub : false,
          fallback_limit: toDeviceLimit(data.fallback_limit),
          min_limit: toDeviceLimit(data.min_limit),
          max_limit: toDeviceLimit(data.max_limit),
        },
      })
    } catch {
      // Error handling is done in the parent context.
    }
  }

  const handleCancel = () => {
    form.reset(formValues)
    toast.success(t('settings.hwid.cancelSuccess', { defaultValue: 'Changes cancelled and original HWID settings restored' }))
  }

  const hwidEnabled = form.watch('enabled')

  if (isLoading) {
    return (
      <div className="w-full p-4 sm:py-6 lg:py-8">
        <div className="space-y-6">
          <Skeleton className="h-16 w-full" />
          <div className="grid gap-4 md:grid-cols-3">
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex min-h-[400px] items-center justify-center p-4 sm:py-6 lg:py-8">
        <p className="text-destructive text-sm">{t('settings.hwid.loadError', { defaultValue: 'Failed to load HWID settings' })}</p>
      </div>
    )
  }

  return (
    <div className="w-full">
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6 p-4 sm:py-6 lg:py-8">
          <HwidPolicyFields form={form} hwidEnabled={hwidEnabled} />
          <HwidDeviceLimits form={form} />

          <SubscriptionFormActions onCancel={handleCancel} isSaving={isSaving} />
        </form>
      </Form>
    </div>
  )
}
