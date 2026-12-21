import { useTranslation } from 'react-i18next'
import { Input } from '@/shared/ui/input'
import type { EndpointSelection, StreamProtocol } from '../../model/blaze/endpoint-selection'
import { outboundSecurity, outboundTransports, type OutboundVariant } from '../../model/blaze/outbound-protocol'
import { StreamSelectors } from '../shared/stream-selectors'

export type OutboundOptions = {
  transport: EndpointSelection['kind']
  security: OutboundVariant
  publicKey: string
}

export function OutboundSelectors({ protocol, options, onChange, pending, allowReality }: {
  protocol: StreamProtocol
  options: OutboundOptions
  onChange: (options: OutboundOptions) => void
  pending: boolean
  allowReality: boolean
}) {
  const { t } = useTranslation()
  const tcp = options.transport === protocol
  return <>
    <StreamSelectors disabled={pending}
      transport={{
        value: options.transport, options: outboundTransports(protocol),
        onValueChange: transport => onChange({ ...options, transport }),
      }}
      security={tcp ? {
        value: options.security, options: outboundSecurity(protocol, t('coreEditor.blaze.noSecurity'), allowReality),
        onValueChange: security => onChange({ ...options, security }),
      } : undefined} />
    {tcp && options.security === 'reality' && <label className="block space-y-1">
      <span>{t('coreEditor.blaze.egressRealityPublicKey')}</span>
      <Input dir="ltr" autoComplete="off" value={options.publicKey}
        onChange={event => onChange({ ...options, publicKey: event.target.value })} />
    </label>}
  </>
}
