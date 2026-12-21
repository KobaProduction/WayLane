import type { ComponentType, ReactNode } from 'react'
import type { UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { DecimalInput } from '@/shared/ui/decimal-input'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Switch } from '@/shared/ui/switch'
import type { HwidSettingsFormInput } from '../model/form'

type HwidControl = UseFormReturn<HwidSettingsFormInput>['control']
type HintComponent = ComponentType<{ content: ReactNode }>

interface HwidFieldCopy {
  title: string
  description: string
  control: HwidControl
  Hint: HintComponent
}

function HwidPolicyToggle({ name, title, description, control, disabled, Hint }: HwidFieldCopy & {
  name: 'enabled' | 'forced' | 'require_hwid_for_manual_sub'
  disabled?: boolean
}) {
  return (
    <FormField control={control} name={name} render={({ field }) => (
      <FormItem className="bg-card hover:bg-accent/50 flex flex-row items-center justify-between gap-4 space-y-0 rounded-md border p-3 transition-colors sm:p-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <FormLabel className="cursor-pointer text-sm font-medium">{title}</FormLabel>
          <Hint content={description} />
        </div>
        <FormControl>
          <Switch checked={field.value} onCheckedChange={field.onChange} disabled={disabled} className="shrink-0" />
        </FormControl>
      </FormItem>
    )} />
  )
}

function HwidDeviceLimit({ name, title, description, control, Hint }: HwidFieldCopy & {
  name: 'fallback_limit' | 'min_limit' | 'max_limit' | 'wireguard_device_limit'
}) {
  return (
    <FormField control={control} name={name} render={({ field }) => (
      <FormItem className="space-y-2">
        {name === 'max_limit' ? <FormLabel className="text-sm font-medium">{title}</FormLabel> :
          <div className="flex items-center gap-2"><FormLabel className="text-sm font-medium">{title}</FormLabel><Hint content={description} /></div>}
        <FormControl>
          <DecimalInput placeholder="0" value={field.value} emptyValue={0} zeroValue={0}
            normalizeDisplayValueOnBlur={Math.floor} onValueChange={value => field.onChange(value ?? 0)} />
        </FormControl>
        {name === 'max_limit' && <Hint content={description} />}
        <FormMessage />
      </FormItem>
    )} />
  )
}

function HwidSectionHeading({ title, description, Hint }: Omit<HwidFieldCopy, 'control'>) {
  return <div className="space-y-1.5">
    <div className="flex items-center gap-2">
      <h3 className="text-base font-semibold sm:text-lg">{title}</h3>
      <Hint content={description} />
    </div>
  </div>
}

interface HwidPolicyFieldsProps {
  form: UseFormReturn<HwidSettingsFormInput>
  Hint: HintComponent
}

function HwidPolicyToggles({ form, Hint }: HwidPolicyFieldsProps) {
  const { t } = useTranslation()
  const hwidEnabled = form.watch('enabled')
  return (
    <section className="space-y-4">
      <HwidSectionHeading Hint={Hint} title={t('settings.hwid.policy.title', { defaultValue: 'Device registration policy' })}
        description={t('settings.hwid.policy.description', { defaultValue: 'Control subscription access by registered hardware IDs.' })} />
      <div className="grid gap-3 lg:grid-cols-3">
        <HwidPolicyToggle Hint={Hint} control={form.control} name="enabled"
          title={t('settings.hwid.enabled.title', { defaultValue: 'Enable HWID checks' })}
          description={t('settings.hwid.enabled.description', { defaultValue: 'Register and enforce device IDs on subscription requests.' })} />
        <HwidPolicyToggle Hint={Hint} control={form.control} name="forced" disabled={!hwidEnabled}
          title={t('settings.hwid.forced.title', { defaultValue: 'Require HWID header' })}
          description={t('settings.hwid.forced.description', { defaultValue: 'Reject subscription requests that do not send X-HWID.' })} />
        <HwidPolicyToggle Hint={Hint} control={form.control} name="require_hwid_for_manual_sub" disabled={!hwidEnabled}
          title={t('settings.hwid.manualSubscription.title', { defaultValue: 'Require HWID on the subscription page' })}
          description={t('settings.hwid.manualSubscription.description', {
            defaultValue: 'Apply device checks to configuration links and app imports on the subscription page.',
          })} />
      </div>
    </section>
  )
}

function HwidDeviceLimits({ form, Hint }: HwidPolicyFieldsProps) {
  const { t } = useTranslation()
  return (
    <section className="space-y-4">
      <HwidSectionHeading Hint={Hint} title={t('settings.hwid.limits.title', { defaultValue: 'Device limits' })}
        description={t('settings.hwid.limits.description', { defaultValue: 'Set the default device count and optional bounds for per-user HWID limits.' })} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <HwidDeviceLimit Hint={Hint} control={form.control} name="fallback_limit"
          title={t('settings.hwid.fallbackLimit.title', { defaultValue: 'Fallback limit' })}
          description={t('settings.hwid.fallbackLimit.description', { defaultValue: 'Used when a user does not have an explicit HWID limit.' })} />
        <HwidDeviceLimit Hint={Hint} control={form.control} name="wireguard_device_limit"
          title={t('settings.hwid.wireguardLimit.title')} description={t('settings.hwid.wireguardLimit.description')} />
        <HwidDeviceLimit Hint={Hint} control={form.control} name="min_limit"
          title={t('settings.hwid.minLimit.title', { defaultValue: 'Minimum limit' })}
          description={t('settings.hwid.minLimit.description', { defaultValue: 'Lower bound applied to per-user limits. Use 0 to disable.' })} />
        <HwidDeviceLimit Hint={Hint} control={form.control} name="max_limit"
          title={t('settings.hwid.maxLimit.title', { defaultValue: 'Maximum limit' })}
          description={t('settings.hwid.maxLimit.description', { defaultValue: 'Upper bound applied to per-user limits. Use 0 to disable.' })} />
      </div>
    </section>
  )
}

export function HwidPolicyFields(props: HwidPolicyFieldsProps) {
  return <Form {...props.form}>
    <div className="space-y-6">
      <HwidPolicyToggles {...props} />
      <HwidDeviceLimits {...props} />
    </div>
  </Form>
}
