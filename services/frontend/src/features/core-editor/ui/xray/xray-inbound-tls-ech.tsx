import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { LoaderButton } from '@/shared/ui/loader-button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Textarea } from '@/shared/ui/textarea'
import { KeyRound } from 'lucide-react'
import type { TFunction } from 'i18next'
import type { Control } from 'react-hook-form'
import type { TlsEchFormPatch } from '../../lib/xray-inbound-draft'
import { securityFieldName, type InboundDialogFormValues } from '../../lib/xray-inbound-form-projection'

type EchUsage = 'default' | 'required' | 'preferred'

export type InboundEchSettingsModel = {
  t: TFunction
  control: Control<InboundDialogFormValues>
  itemClassName: string
  echUsageOption: EchUsage
  setEchUsageOption: (usage: EchUsage) => void
  applyTlsEchPatch: (patch: TlsEchFormPatch) => void
  handleGenerateEchCertificate: () => void
}

type EchSettingsProps = { model: InboundEchSettingsModel }

type EchForceQueryControlProps = EchSettingsProps & { value: string; onChange: (value: string) => void }

function EchForceQueryControl({ model, value, onChange }: EchForceQueryControlProps) {
  const { applyTlsEchPatch, t } = model
  return (
    <FormItem className="w-full min-w-0">
      <FormLabel className="text-muted-foreground text-xs font-medium">{t('coreEditor.inbound.ech.forceQuery', { defaultValue: 'ECH force query' })}</FormLabel>
      <Select value={value && String(value).trim() !== '' ? value : '__default'} onValueChange={choice => {
        const next = choice === '__default' ? '' : choice
        onChange(next)
        applyTlsEchPatch({ echForceQuery: next })
      }}>
        <FormControl>
          <SelectTrigger className="h-10 w-full min-w-0"><SelectValue /></SelectTrigger>
        </FormControl>
        <SelectContent>
          <SelectItem value="__default">{t('coreEditor.inbound.ech.forceQueryDefault', { defaultValue: 'Default' })}</SelectItem>
          <SelectItem value="none">none</SelectItem>
          <SelectItem value="half">half</SelectItem>
          <SelectItem value="full">full</SelectItem>
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

type EchTextFieldProps = EchSettingsProps & {
  name: 'echServerKeys' | 'echConfigList'
  label: string
  placeholder: string
}

function EchTextControl({ model, name, label, placeholder, value, onChange }: EchTextFieldProps & {
  value: string; onChange: (value: string) => void
}) {
  return (
    <FormItem className="w-full min-w-0 sm:col-span-2">
      <FormLabel className="text-muted-foreground text-xs font-medium">{label}</FormLabel>
      <FormControl>
        <Textarea dir="ltr" rows={3} className="min-h-[72px] w-full min-w-0 resize-y text-xs"
          placeholder={placeholder} defaultValue={value ?? ''} onBlur={event => {
            const next = event.target.value
            onChange(next)
            model.applyTlsEchPatch({ [name]: next })
          }}
        />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function EchTextField(props: EchTextFieldProps) {
  return <FormField control={props.model.control} name={securityFieldName(props.name)} render={({ field }) => (
    <EchTextControl {...props} value={field.value} onChange={field.onChange} />
  )} />
}

function EchUsageOption({ model }: EchSettingsProps) {
  const { echUsageOption, setEchUsageOption, t } = model
  return (
    <FormItem className="w-full min-w-0">
      <FormLabel className="text-muted-foreground text-xs font-medium">{t('coreEditor.inbound.ech.usageOption', { defaultValue: 'Usage option' })}</FormLabel>
      <Select value={echUsageOption} onValueChange={value => setEchUsageOption(value as typeof echUsageOption)}>
        <FormControl>
          <SelectTrigger className="h-10 w-full min-w-0"><SelectValue /></SelectTrigger>
        </FormControl>
        <SelectContent>
          <SelectItem value="default">{t('coreEditor.inbound.ech.usageDefault', { defaultValue: 'Default' })}</SelectItem>
          <SelectItem value="preferred">{t('coreEditor.inbound.ech.usagePreferred', { defaultValue: 'Preferred' })}</SelectItem>
          <SelectItem value="required">{t('coreEditor.inbound.ech.usageRequired', { defaultValue: 'Required' })}</SelectItem>
        </SelectContent>
      </Select>
    </FormItem>
  )
}

export function InboundTlsEchSettings({ model }: EchSettingsProps) {
  const { control, handleGenerateEchCertificate, itemClassName, t } = model
  return (
    <Accordion type="single" collapsible className="w-full min-w-0 sm:col-span-2">
      <AccordionItem value="ech" className={itemClassName}>
        <AccordionTrigger>
          <div className="flex min-w-0 items-center gap-2">
            <KeyRound className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
            <span className="truncate text-left">{t('coreEditor.inbound.ech.sectionTitle', { defaultValue: 'ECH (Encrypted Client Hello)' })}</span>
          </div>
        </AccordionTrigger>
        <AccordionContent className="space-y-4 px-2 pb-4">
          <p className="text-muted-foreground text-xs leading-relaxed">
            {t('coreEditor.inbound.ech.sectionHint', {
              defaultValue: 'Configure ECH server keys, config list, and force-query behavior. Generate fills key material according to the usage option.',
            })}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <EchUsageOption model={model} />
            <FormField control={control} name={securityFieldName('echForceQuery')} render={({ field }) => (
              <EchForceQueryControl model={model} value={field.value} onChange={field.onChange} />
            )} />
            <EchTextField model={model} name="echServerKeys"
              label={t('coreEditor.inbound.ech.echKey', { defaultValue: 'ECH key' })}
              placeholder="ECH server keys (PEM or base64 per Xray TLS ECH docs)"
            />
            <EchTextField model={model} name="echConfigList"
              label={t('coreEditor.inbound.ech.echConfig', { defaultValue: 'ECH config' })}
              placeholder="ECH ECHConfigList (base64 per Xray docs)"
            />
          </div>
          <LoaderButton type="button" onClick={handleGenerateEchCertificate}
            className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11" isLoading={false}
          >
            <span className="flex items-center gap-2 truncate">{t('coreEditor.inbound.ech.generateCert', { defaultValue: 'Generate ECH certificate' })}</span>
          </LoaderButton>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  )
}
