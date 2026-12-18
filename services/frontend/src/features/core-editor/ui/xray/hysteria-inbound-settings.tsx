import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { PasswordInput } from '@/shared/ui/password-input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { Textarea } from '@/shared/ui/textarea'
import { isPlainRecord } from '@/shared/lib/is-plain-record'
import { cn } from '@/shared/lib/utils'
import type { TFunction } from 'i18next'
import type { UseFormReturn } from 'react-hook-form'
import type { HysteriaServerPatch } from '../../lib/xray-inbound-draft'
import type { InboundDialogFormValues } from '../../lib/xray-inbound-form-projection'

type HysteriaSettingsModel = {
  form: UseFormReturn<InboundDialogFormValues>
  t: TFunction
  hysteriaMasqueradeType: string | undefined
  patchHysteriaServerSettings: (patch: HysteriaServerPatch) => void
  generatePassword: () => string
}

type HysteriaViewProps = { model: HysteriaSettingsModel }

type HysteriaTextFieldProps = HysteriaViewProps & {
  name: string
  label: string
  onValue: (value: string) => void
  placeholder?: string
  className?: string
  inputClassName?: string
  inputMode?: 'numeric'
  rows?: number
  password?: boolean
  markInvalid?: boolean
}

type HysteriaTextControlProps = Omit<HysteriaTextFieldProps, 'model' | 'name' | 'onValue'> & {
  value: string
  onChange: (value: string) => void
  invalid: boolean
}

function HysteriaTextInput({ rows, password, inputClassName, placeholder, inputMode, markInvalid, invalid, value, onChange }: HysteriaTextControlProps) {
  const field = { dir: 'ltr', value: value ?? '', placeholder }
  if (rows) return <Textarea {...field} rows={rows} className={inputClassName} onChange={event => onChange(event.target.value)} />
  if (password) {
    return <PasswordInput {...field} autoComplete="new-password" className="h-10" onChange={event => onChange(event.target.value)} />
  }
  return <Input {...field} inputMode={inputMode} className="h-10" isError={markInvalid ? invalid : undefined}
    onChange={event => onChange(event.target.value)} />
}

function HysteriaTextControl(props: HysteriaTextControlProps) {
  return (
    <FormItem className={props.className ?? 'sm:col-span-2'}>
      <FormLabel className="text-muted-foreground text-xs font-semibold tracking-wide">{props.label}</FormLabel>
      <FormControl><HysteriaTextInput {...props} /></FormControl>
      <FormMessage />
    </FormItem>
  )
}

function HysteriaTextField({ model, name, onValue, ...props }: HysteriaTextFieldProps) {
  return <FormField control={model.form.control} name={name} render={({ field, fieldState }) => (
    <HysteriaTextControl {...props} value={field.value} invalid={!!fieldState.error} onChange={value => {
      field.onChange(value)
      onValue(value)
    }} />
  )} />
}

type HysteriaToggleProps = HysteriaViewProps & {
  name: string
  label: string
  onValue: (enabled: boolean) => void
  hint?: string
}

function HysteriaToggleControl({ label, hint, checked, onChange }: Pick<HysteriaToggleProps, 'label' | 'hint'> & {
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  const caption = <FormLabel className="cursor-pointer text-sm font-medium">{label}</FormLabel>
  return (
    <FormItem className={cn('flex min-h-10 flex-row items-center justify-between gap-3 space-y-0 rounded-md border px-3 py-2', hint && 'sm:col-span-2')}>
      {hint ? <div className="min-w-0 space-y-0.5">{caption}<p className="text-muted-foreground text-[11px]">{hint}</p></div> : caption}
      <FormControl><Switch checked={checked} onCheckedChange={onChange} /></FormControl>
    </FormItem>
  )
}

function HysteriaToggleField({ model, name, label, hint, onValue }: HysteriaToggleProps) {
  return <FormField control={model.form.control} name={name} render={({ field }) => (
    <HysteriaToggleControl label={label} hint={hint} checked={field.value === 'true'} onChange={checked => {
      field.onChange(checked ? 'true' : 'false')
      onValue(checked)
    }} />
  )} />
}

function updateHysteriaNumber(value: string, apply: (parsed: number | undefined) => void): void {
  const trimmed = value.trim()
  if (trimmed === '') {
    apply(undefined)
    return
  }
  const parsed = Number(trimmed)
  if (Number.isFinite(parsed)) apply(parsed)
}

function HysteriaUdpIdleTimeoutField({ model }: HysteriaViewProps) {
  return <HysteriaTextField model={model} name="hysteriaUdpIdleTimeout" markInvalid
    label={model.t('coreEditor.inbound.hysteria.udpIdleTimeout', { defaultValue: 'UDP Idle Timeout (seconds)' })}
    onValue={value => updateHysteriaNumber(value, udpIdleTimeout => model.patchHysteriaServerSettings({ udpIdleTimeout }))}
  />
}

function setHysteriaSalamanderEnabled(model: HysteriaSettingsModel, checked: boolean): void {
  const { form, patchHysteriaServerSettings } = model
  if (!checked) {
    form.setValue('hysteriaObfsPassword', '')
    form.setValue('hysteriaObfsPacketSize', '')
    patchHysteriaServerSettings({ salamander: undefined })
    return
  }
  const password = form.getValues('hysteriaObfsPassword') || model.generatePassword()
  const packetSize = form.getValues('hysteriaObfsPacketSize') || ''
  form.setValue('hysteriaObfsPassword', password)
  patchHysteriaServerSettings({ salamander: { password, packetSize } })
}

function HysteriaSalamanderSettings({ model }: HysteriaViewProps) {
  const { form, patchHysteriaServerSettings, t } = model
  return (
    <>
      <HysteriaToggleField model={model} name="hysteriaObfsEnabled"
        label={t('coreEditor.inbound.hysteria.obfs', { defaultValue: 'Salamander obfuscation (FinalMask)' })}
        hint={t('coreEditor.inbound.hysteria.obfsHint', {
          defaultValue: 'Writes streamSettings.finalmask.udp salamander. Optional packetSize enables Gecko (max 2048).',
        })}
        onValue={checked => setHysteriaSalamanderEnabled(model, checked)}
      />
      {form.watch('hysteriaObfsEnabled') === 'true' && (
        <div className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
          <HysteriaTextField model={model} name="hysteriaObfsPassword" className="min-w-0" password
            label={t('coreEditor.inbound.hysteria.obfsPassword', { defaultValue: 'Salamander password' })}
            onValue={password => patchHysteriaServerSettings({ salamander: { password, packetSize: form.getValues('hysteriaObfsPacketSize') } })}
          />
          <HysteriaTextField model={model} name="hysteriaObfsPacketSize" className="min-w-0" placeholder="512-1200"
            label={t('coreEditor.inbound.hysteria.obfsPacketSize', { defaultValue: 'Packet size (Gecko)' })}
            onValue={packetSize => patchHysteriaServerSettings({ salamander: { password: form.getValues('hysteriaObfsPassword'), packetSize } })}
          />
        </div>
      )}
    </>
  )
}

type HysteriaMasqueradeSelectProps = HysteriaViewProps & { value: string; onChange: (value: string) => void }

function HysteriaMasqueradeSelect({ model, value, onChange }: HysteriaMasqueradeSelectProps) {
  const { t, patchHysteriaServerSettings } = model
  return (
    <FormItem className="sm:col-span-2">
      <FormLabel className="text-muted-foreground text-xs font-semibold tracking-wide">
        {t('coreEditor.inbound.hysteria.masqueradeType', { defaultValue: 'Masquerade Type' })}
      </FormLabel>
      <Select value={value || '__none'} onValueChange={type => {
        onChange(type)
        patchHysteriaServerSettings({ masquerade: type === '__none' ? undefined : { type, dir: undefined, url: undefined, content: undefined } })
      }}>
        <FormControl>
          <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
        </FormControl>
        <SelectContent>
          <SelectItem value="__none">{t('coreEditor.inbound.hysteria.masqueradeNone', { defaultValue: 'None' })}</SelectItem>
          <SelectItem value="file">{t('coreEditor.inbound.hysteria.masqueradeFile', { defaultValue: 'file' })}</SelectItem>
          <SelectItem value="proxy">{t('coreEditor.inbound.hysteria.masqueradeProxy', { defaultValue: 'proxy' })}</SelectItem>
          <SelectItem value="string">{t('coreEditor.inbound.hysteria.masqueradeString', { defaultValue: 'string' })}</SelectItem>
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

function HysteriaProxyMasqueradeFields({ model }: HysteriaViewProps) {
  const { t, patchHysteriaServerSettings } = model
  return (
    <>
      <HysteriaTextField model={model} name="hysteriaMasqueradeUrl"
        label={t('coreEditor.inbound.hysteria.masqueradeUrl', { defaultValue: 'URL' })}
        onValue={url => patchHysteriaServerSettings({ masquerade: { type: 'proxy', url } })}
      />
      <div className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
        <HysteriaToggleField model={model} name="hysteriaMasqueradeRewriteHost"
          label={t('coreEditor.inbound.hysteria.masqueradeRewriteHost', { defaultValue: 'Rewrite Host' })}
          onValue={rewriteHost => patchHysteriaServerSettings({ masquerade: { type: 'proxy', rewriteHost } })}
        />
        <HysteriaToggleField model={model} name="hysteriaMasqueradeInsecure"
          label={t('coreEditor.inbound.hysteria.masqueradeInsecure', { defaultValue: 'Insecure' })}
          onValue={insecure => patchHysteriaServerSettings({ masquerade: { type: 'proxy', insecure } })}
        />
      </div>
    </>
  )
}

function updateHysteriaMasqueradeHeaders(model: HysteriaSettingsModel, value: string): void {
  const trimmed = value.trim()
  if (!trimmed) {
    model.patchHysteriaServerSettings({ masquerade: { type: 'string', headers: undefined } })
    return
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (isPlainRecord(parsed)) {
      model.patchHysteriaServerSettings({ masquerade: { type: 'string', headers: parsed as Record<string, string> } })
    }
  } catch {
    // Keep typing until JSON is valid.
  }
}

function HysteriaStringMasqueradeFields({ model }: HysteriaViewProps) {
  const { t, patchHysteriaServerSettings } = model
  return (
    <>
      <HysteriaTextField model={model} name="hysteriaMasqueradeContent" rows={4} inputClassName="text-xs"
        label={t('coreEditor.inbound.hysteria.masqueradeContent', { defaultValue: 'Content' })}
        onValue={content => patchHysteriaServerSettings({ masquerade: { type: 'string', content } })}
      />
      <HysteriaTextField model={model} name="hysteriaMasqueradeHeaders" rows={3} inputClassName="font-mono text-xs"
        label={t('coreEditor.inbound.hysteria.masqueradeHeaders', { defaultValue: 'Headers (JSON object)' })}
        placeholder='{"key": "value"}' onValue={value => updateHysteriaMasqueradeHeaders(model, value)}
      />
      <HysteriaTextField model={model} name="hysteriaMasqueradeStatusCode" inputMode="numeric" placeholder="200"
        label={t('coreEditor.inbound.hysteria.masqueradeStatusCode', { defaultValue: 'Status Code' })}
        onValue={value => updateHysteriaNumber(value, statusCode => patchHysteriaServerSettings({ masquerade: { type: 'string', statusCode } }))}
      />
    </>
  )
}

function HysteriaMasqueradeSettings({ model }: HysteriaViewProps) {
  const { form, hysteriaMasqueradeType, patchHysteriaServerSettings, t } = model
  return (
    <>
      <FormField control={form.control} name="hysteriaMasqueradeType" render={({ field }) => (
        <HysteriaMasqueradeSelect model={model} value={field.value} onChange={field.onChange} />
      )} />
      {hysteriaMasqueradeType === 'file' && (
        <HysteriaTextField model={model} name="hysteriaMasqueradeDir"
          label={t('coreEditor.inbound.hysteria.masqueradeDir', { defaultValue: 'Directory' })}
          onValue={dir => patchHysteriaServerSettings({ masquerade: { type: 'file', dir } })}
        />
      )}
      {hysteriaMasqueradeType === 'proxy' && <HysteriaProxyMasqueradeFields model={model} />}
      {hysteriaMasqueradeType === 'string' && <HysteriaStringMasqueradeFields model={model} />}
    </>
  )
}

export function HysteriaInboundSettings({ model }: HysteriaViewProps) {
  return (
    <>
      <HysteriaUdpIdleTimeoutField model={model} />
      <HysteriaSalamanderSettings model={model} />
      <HysteriaMasqueradeSettings model={model} />
    </>
  )
}
