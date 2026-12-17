import type { UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { FormField, FormItem, FormLabel, FormControl } from '@/shared/ui/form'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { FinalmaskTextField, FinalmaskNumberField } from './xray-stream-finalmask-fields'

type MaskForm = UseFormReturn<any>
type Translate = ReturnType<typeof useTranslation>['t']
type QuicSelectProps = {
  form: MaskForm
  name: string
  label: string
  placeholder: string
  choices: readonly { value: string; label: string }[]
  defaultEmpty?: string
}

const congestionModes = ['reno', 'bbr', 'brutal', 'force-brutal'] as const
const bbrProfiles = ['conservative', 'standard', 'aggressive'] as const
const windowAndStreamFields = [
  { path: 'initStreamReceiveWindow', label: 'initStreamRxWindow', placeholder: 'streamWindowPlaceholder' },
  { path: 'maxStreamReceiveWindow', label: 'maxStreamRxWindow', placeholder: 'streamWindowPlaceholder' },
  { path: 'initConnectionReceiveWindow', label: 'initConnectionRxWindow', placeholder: 'connectionWindowPlaceholder' },
  { path: 'maxConnectionReceiveWindow', label: 'maxConnectionRxWindow', placeholder: 'connectionWindowPlaceholder' },
  { path: 'maxIncomingStreams', label: 'maxIncomingStreams', placeholder: 'streamsCountPlaceholder', min: 8 },
  { path: 'maxIdleTimeout', label: 'maxIdleTimeout', placeholder: 'maxIdleTimeoutPlaceholder', min: 4, max: 120 },
  { path: 'keepAlivePeriod', label: 'keepAlivePeriod', placeholder: 'keepAlivePeriodPlaceholder', min: 2, max: 60 },
]

function choiceLabels(values: readonly string[]) {
  return values.map(value => ({ value, label: value }))
}

function QuicSelect({ form, name, label, placeholder, choices, defaultEmpty }: QuicSelectProps) {
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel className="text-xs">{label}</FormLabel>
          <Select onValueChange={value => field.onChange(defaultEmpty && value === defaultEmpty ? undefined : value)} value={field.value || defaultEmpty || ''}>
            <FormControl>
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder={placeholder} />
              </SelectTrigger>
            </FormControl>
            <SelectContent side="top">
              {choices.map(choice => <SelectItem key={choice.value} value={choice.value}>{choice.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </FormItem>
      )}
    />
  )
}

function QuicSwitchField({ form, name, label }: { form: MaskForm; name: string; label: string }) {
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem dir="ltr" className="mt-6 flex min-h-9 items-center justify-between gap-3 rounded-md border px-3 py-2">
          <FormLabel className="min-w-0 cursor-pointer truncate text-left text-xs font-normal">{label}</FormLabel>
          <FormControl>
            <Switch checked={!!field.value} onCheckedChange={field.onChange} className="scale-75" />
          </FormControl>
        </FormItem>
      )}
    />
  )
}

function QuicCongestionSettings({ form, t }: { form: MaskForm; t: Translate }) {
  const bbrChoices = [{ value: '__none__', label: t('hostsDialog.finalmask.bbrDefault') }, ...choiceLabels(bbrProfiles)]
  const mbpsPlaceholder = t('hostsDialog.finalmask.mbpsPlaceholder')
  return (
    <div className="grid grid-cols-2 gap-3">
      <QuicSelect form={form} name="quicParams.congestion" label={t('hostsDialog.finalmask.congestion')}
        placeholder={t('hostsDialog.finalmask.selectCongestion')} choices={choiceLabels(congestionModes)} />
      <QuicSelect form={form} name="quicParams.bbrProfile" label={t('hostsDialog.finalmask.bbrProfile')}
        placeholder={t('hostsDialog.finalmask.selectBbrProfile')} choices={bbrChoices} defaultEmpty="__none__" />
      <QuicSwitchField form={form} name="quicParams.debug" label={t('hostsDialog.finalmask.debug')} />
      <FinalmaskTextField form={form} name="quicParams.brutalUp" label={t('hostsDialog.finalmask.brutalUp')} placeholder={mbpsPlaceholder} />
      <FinalmaskTextField form={form} name="quicParams.brutalDown" label={t('hostsDialog.finalmask.brutalDown')} placeholder={mbpsPlaceholder} />
    </div>
  )
}

function LegacyQuicUdpHop({ form, t }: { form: MaskForm; t: Translate }) {
  return (
    <div className="border-t pt-3">
      <h5 className="mb-2 text-xs font-semibold">{t('hostsDialog.finalmask.udpHop')}</h5>
      <p className="text-muted-foreground mb-2 text-[11px] leading-relaxed">{t('hostsDialog.finalmask.udpHopLegacyHint')}</p>
      <div className="bg-muted/5 grid grid-cols-2 gap-3 rounded-md border p-3">
        <FinalmaskTextField form={form} name="quicParams.udpHop.ports" label={t('hostsDialog.finalmask.ports')} placeholder={t('hostsDialog.finalmask.portsPlaceholder')} />
        <FinalmaskTextField form={form} name="quicParams.udpHop.interval" label={t('hostsDialog.finalmask.interval')} placeholder={t('hostsDialog.finalmask.intervalPlaceholder')} />
      </div>
    </div>
  )
}

function QuicWindowsAndStream({ form, t }: { form: MaskForm; t: Translate }) {
  return (
    <div className="border-t pt-3">
      <h5 className="mb-2 text-xs font-semibold">{t('hostsDialog.finalmask.windowsAndStream')}</h5>
      <p className="text-muted-foreground mb-2 text-[11px] leading-relaxed">{t('hostsDialog.finalmask.windowsAndStreamHint')}</p>
      <div className="grid grid-cols-2 gap-3">
        {windowAndStreamFields.map(({ path, label, placeholder, min, max }) => (
          <FinalmaskNumberField key={path} form={form} name={'quicParams.' + path}
            label={t('hostsDialog.finalmask.' + label)} placeholder={t('hostsDialog.finalmask.' + placeholder)} min={min} max={max} />
        ))}
        <QuicSwitchField form={form} name="quicParams.disablePathMTUDiscovery" label={t('hostsDialog.finalmask.disablePmtuDiscovery')} />
      </div>
    </div>
  )
}

export function QuicParamsForm({ form }: { form: MaskForm }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-4">
      <QuicCongestionSettings form={form} t={t} />
      <LegacyQuicUdpHop form={form} t={t} />
      <QuicWindowsAndStream form={form} t={t} />
    </div>
  )
}
