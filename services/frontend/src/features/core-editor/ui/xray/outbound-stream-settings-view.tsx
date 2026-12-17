
import { AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Cable } from 'lucide-react'
import { FieldMessages } from './stream-form-inputs'
import { getOutboundStreamSecuritySelectValues } from '../../lib/outbound-stream-dynamic'
import { outboundStreamNetworkSelectLabel } from './outbound-section-values'
import { FieldRow } from './outbound-field-row'
import { useOutboundStreamSettings, type OutboundStreamSettingsAccordionProps, type StreamParts } from './outbound-stream-settings-model'
import { OutboundTlsFields, OutboundRealityFields } from './outbound-stream-security-fields'
import { OutboundTransportFields, StreamSocketOptions } from './outbound-stream-transport-fields'

function StreamTransportPicker({ props, model }: StreamParts) {
  const { t, streamIssues } = props
  const { streamNetwork, streamNetworkSelectValues, changeNetwork } = model
  return (
          <FieldRow label={t('coreEditor.field.network', { defaultValue: 'Transport Protocol' })}>
            <Select
              dir="ltr"
              value={streamNetwork}
              onValueChange={changeNetwork}
            >
              <SelectTrigger className="h-10 w-full min-w-0" dir="ltr">
                <SelectValue />
              </SelectTrigger>
              <SelectContent dir="ltr">
                {streamNetworkSelectValues.map(n => (
                  <SelectItem key={n} value={n}>
                    {outboundStreamNetworkSelectLabel(n)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldMessages issues={streamIssues} field="transport" />
          </FieldRow>
  )
}

function StreamSecurityOption({ props, model, security }: StreamParts & { security: string }) {
  const { t } = props
  if (security === 'none') return <SelectItem value="none">None</SelectItem>
  if (security === 'tls') return <SelectItem value="tls">TLS</SelectItem>
  if (model.realityTransportOk) return <SelectItem value="reality">Reality</SelectItem>
  return <SelectItem value="reality" disabled>{t('coreEditor.outbound.realityUnavailableTransport', {
    defaultValue: 'Reality (not available for this transport)',
  })}</SelectItem>
}

function StreamSecurityPicker({ props, model }: StreamParts) {
  const { ob, t, streamIssues } = props
  const { streamSecurity, changeSecurity } = model
  return (
    <FieldRow label={t('coreEditor.field.securityType', { defaultValue: 'Security Layer' })}>
      <Select dir="ltr" value={streamSecurity} onValueChange={changeSecurity}>
        <SelectTrigger className="h-10 w-full min-w-0" dir="ltr"><SelectValue /></SelectTrigger>
        <SelectContent dir="ltr">
          {getOutboundStreamSecuritySelectValues(ob.protocol, streamSecurity).map(security => (
            <StreamSecurityOption key={security} props={props} model={model} security={security} />
          ))}
        </SelectContent>
      </Select>
      <FieldMessages issues={streamIssues} field="security" />
    </FieldRow>
  )
}

export function OutboundStreamSettingsAccordion(props: OutboundStreamSettingsAccordionProps) {
  const { t } = props
  const model = useOutboundStreamSettings(props)
  const { streamSecurity, streamNetwork } = model
  return (
    <AccordionItem value="stream" className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline">
      <AccordionTrigger>
        <div className="flex flex-wrap items-center gap-2">
          <Cable className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
          <span>{t('coreEditor.outbound.streamSection', { defaultValue: 'Stream & Security' })}</span>
          {(streamSecurity !== 'none' || streamNetwork !== 'tcp') && (
            <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px] font-medium">
              {streamNetwork}
              {streamSecurity !== 'none' ? ` · ${streamSecurity}` : ''}
            </span>
          )}
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-2 pb-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <StreamTransportPicker props={props} model={model} />
          <StreamSecurityPicker props={props} model={model} />
          <OutboundTlsFields props={props} model={model} />
          <OutboundRealityFields props={props} model={model} />
          <OutboundTransportFields props={props} model={model} />
          <StreamSocketOptions props={props} model={model} />
        </div>
      </AccordionContent>
    </AccordionItem>
  )
}
