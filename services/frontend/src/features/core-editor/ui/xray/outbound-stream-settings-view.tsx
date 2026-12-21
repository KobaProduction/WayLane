
import { AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { StreamSelectors } from '../shared/stream-selectors'
import { securityOptions, transportOptions } from '../../lib/stream-options'
import { Cable } from 'lucide-react'
import { FieldMessages } from './stream-form-inputs'
import { getOutboundStreamSecuritySelectValues } from '../../lib/outbound-stream-dynamic'
import { useOutboundStreamSettings, type OutboundStreamSettingsAccordionProps, type StreamParts } from './outbound-stream-settings-model'
import { OutboundTlsFields, OutboundRealityFields } from './outbound-stream-security-fields'
import { OutboundTransportFields, StreamSocketOptions } from './outbound-stream-transport-fields'

function OutboundStreamChoices({ props, model }: StreamParts) {
  const { ob, t, streamIssues } = props
  const { streamNetwork, streamNetworkSelectValues, changeNetwork, streamSecurity, changeSecurity } = model
  const values = getOutboundStreamSecuritySelectValues(ob.protocol, streamSecurity)
  const unavailable = model.realityTransportOk ? undefined : t('coreEditor.outbound.realityUnavailableTransport')
  return <StreamSelectors transport={{
    value: streamNetwork, options: transportOptions(streamNetworkSelectValues), onValueChange: changeNetwork,
    message: <FieldMessages issues={streamIssues} field="transport" />,
  }} security={{
    value: streamSecurity, options: securityOptions(values, t('coreEditor.blaze.noSecurity'), unavailable),
    onValueChange: changeSecurity, message: <FieldMessages issues={streamIssues} field="security" />,
  }} />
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
          <OutboundStreamChoices props={props} model={model} />
          <OutboundTlsFields props={props} model={model} />
          <OutboundRealityFields props={props} model={model} />
          <OutboundTransportFields props={props} model={model} />
          <StreamSocketOptions props={props} model={model} />
        </div>
      </AccordionContent>
    </AccordionItem>
  )
}
