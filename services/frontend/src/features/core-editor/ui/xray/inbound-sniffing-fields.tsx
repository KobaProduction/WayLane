import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Checkbox } from '@/shared/ui/checkbox'
import { FormControl, FormField, FormItem, FormLabel } from '@/shared/ui/form'
import { Switch } from '@/shared/ui/switch'
import type { Inbound } from '@waylane/xray-config-kit'
import type { TFunction } from 'i18next'
import { Shield } from 'lucide-react'
import type { UseFormReturn } from 'react-hook-form'
import { parseSniffingDestOverride, SNIFFING_DEST_OVERRIDE_OPTIONS } from '../../lib/xray-inbound-sniffing'

type SniffingProps = {
  form: UseFormReturn<Record<string, string>>
  enabled: boolean
  current: unknown
  patchInbound: (patch: Partial<Inbound>) => void
  t: TFunction
  itemClassName: string
}

type BooleanFieldProps = {
  form: SniffingProps['form']
  name: string
  label: string
  primary?: boolean
  onChecked: (checked: boolean) => void
}

function InboundSniffingSwitch({ form, name, label, primary, onChecked }: BooleanFieldProps) {
  const labelClass = primary ? 'cursor-pointer text-sm font-medium' : 'cursor-pointer text-xs font-medium'
  const itemClass = primary ? 'py-1' : 'py-0'
  return (
    <FormField control={form.control} name={name} render={({ field }) => (
      <FormItem className={`flex flex-row items-center justify-between gap-3 space-y-0 ${itemClass}`}>
        <FormLabel className={labelClass}>{label}</FormLabel>
        <FormControl>
          <Switch checked={!!field.value && field.value !== 'false'} onCheckedChange={(checked: boolean) => {
            field.onChange(checked ? 'true' : 'false')
            onChecked(checked)
          }} />
        </FormControl>
      </FormItem>
    )} />
  )
}

function patchSniffing(props: SniffingProps, value: Record<string, unknown>): void {
  props.patchInbound({ sniffing: { ...(props.current as Record<string, unknown>), ...value } } as Partial<Inbound>)
}

function setSniffingEnabled(props: SniffingProps, enabled: boolean): void {
  const { form } = props
  if (!enabled) {
    form.setValue('sniffingDestOverride', JSON.stringify([]))
    form.setValue('sniffingMetadataOnly', 'false')
    form.setValue('sniffingRouteOnly', 'false')
    props.patchInbound({ sniffing: undefined } as Partial<Inbound>)
    return
  }
  const destOverride = [...SNIFFING_DEST_OVERRIDE_OPTIONS]
  form.setValue('sniffingDestOverride', JSON.stringify(destOverride))
  patchSniffing(props, {
    enabled: true,
    destOverride,
    metadataOnly: form.getValues('sniffingMetadataOnly') === 'true',
    routeOnly: form.getValues('sniffingRouteOnly') === 'true',
  })
}

type ProtocolChoicesProps = {
  selected: string[]
  toggle: (protocol: string, checked: boolean) => void
}

function SniffingProtocolChoices({ selected, toggle }: ProtocolChoicesProps) {
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-2.5 sm:gap-x-6">
      {SNIFFING_DEST_OVERRIDE_OPTIONS.map(protocol => (
        <label key={protocol} className="text-foreground flex cursor-pointer items-center gap-2.5 text-xs font-medium tracking-wide uppercase select-none">
          <Checkbox checked={selected.includes(protocol)} onCheckedChange={checked => toggle(protocol, checked === true)} />
          <span>{protocol}</span>
        </label>
      ))}
    </div>
  )
}

function SniffingProtocols(props: SniffingProps) {
  const { form, t } = props
  return (
    <FormField control={form.control} name="sniffingDestOverride" render={({ field }) => {
      const selected = parseSniffingDestOverride(field.value)
      const toggle = (protocol: string, checked: boolean) => {
        const destOverride = checked ? [...new Set([...selected, protocol])] : selected.filter(item => item !== protocol)
        field.onChange(JSON.stringify(destOverride))
        patchSniffing(props, { destOverride })
      }
      return (
        <FormItem className="space-y-2 py-0">
          <FormLabel className="text-muted-foreground text-xs font-medium">{t('coreEditor.inbound.sniffing.destOverride', { defaultValue: 'Dest override' })}</FormLabel>
          <FormControl>
            <SniffingProtocolChoices selected={selected} toggle={toggle} />
          </FormControl>
        </FormItem>
      )
    }} />
  )
}

function SniffingDetails(props: SniffingProps) {
  const { form, t } = props
  return (
    <div className="border-border/60 space-y-3 border-t pt-3">
      <SniffingProtocols {...props} />
      <InboundSniffingSwitch form={form} name="sniffingMetadataOnly"
        label={t('coreEditor.inbound.sniffing.metadataOnly', { defaultValue: 'Metadata only' })}
        onChecked={metadataOnly => patchSniffing(props, { metadataOnly })} />
      <InboundSniffingSwitch form={form} name="sniffingRouteOnly"
        label={t('coreEditor.inbound.sniffing.routeOnly', { defaultValue: 'Route only' })}
        onChecked={routeOnly => patchSniffing(props, { routeOnly })} />
    </div>
  )
}

export function InboundSniffingFields(props: SniffingProps) {
  const { enabled, form, itemClassName, t } = props
  return (
    <Accordion type="single" collapsible className="mt-0! sm:col-span-2">
      <AccordionItem value="sniffing" className={itemClassName}>
        <AccordionTrigger>
          <div className="flex items-center gap-2">
            <Shield className="text-muted-foreground h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{t('coreEditor.inbound.sniffing.section', { defaultValue: 'Sniffing' })}</span>
          </div>
        </AccordionTrigger>
        <AccordionContent className="pt-0 pb-3">
          <div className="flex flex-col gap-3">
            <InboundSniffingSwitch form={form} name="sniffingEnabled" primary
              label={t('coreEditor.inbound.sniffing.enabled', { defaultValue: 'Enabled' })}
              onChecked={checked => setSniffingEnabled(props, checked)} />
            {enabled ? <SniffingDetails {...props} /> : null}
          </div>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  )
}
