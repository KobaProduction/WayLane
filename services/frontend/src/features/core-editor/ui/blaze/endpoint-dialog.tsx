import { useEffect, useState } from 'react'
import { useStreamProtocol } from './use-stream-protocol'
import { EndpointIdentity } from '../shared/endpoint-identity'
import { EndpointForm } from '../shared/endpoint-form'
import { isStreamProtocol, outboundSelection } from '../../model/blaze/outbound-protocol'
import { OutboundSelectors, type OutboundOptions } from './outbound-selectors'
import { realityOutbound } from './native-egress-fields'
import type { BlazeEntryChange, BlazeEgressChange } from '../../lib/blaze-document-draft'
import { endpointLabels, type EndpointSelection } from '../../model/blaze/endpoint-selection'
import { EndpointFields } from './endpoint-fields'
import { endpointChange, initialEndpoint, invalidEndpointAddress, transportOptions, validNewEndpoint,
  type ChangeField, type Direction, type Transport } from '../../model/blaze/endpoint-draft'

type EndpointProps = {
  direction: Direction
  item: EndpointSelection
  onStage: (change: BlazeEntryChange) => Promise<boolean>
  onStageReality?: (change: BlazeEgressChange) => Promise<boolean>
  onClose: () => void
  onDirtyChange: (value: boolean) => void
}

function transportDescription(mode: Transport) {
  if (mode.quic) return 'QUIC'
  if (mode.shadow) return 'TCP · ShadowTLS'
  return mode.tls ? 'TCP · TLS' : 'TCP'
}

export function EndpointDialog(props: EndpointProps) {
  const { item, onStage, onClose, onDirtyChange } = props
  const outbound = props.direction === 'outbound'
  const [initial] = useState(() => initialEndpoint(item, outbound))
  const [draft, setDraft] = useState(initial)
  const [defaults] = useState<OutboundOptions>({ transport: item.kind, security: item.kind, publicKey: '' })
  const [options, setOptions] = useState(defaults)
  const stream = outbound && item.name === undefined && isStreamProtocol(item.kind) ? item.kind : null
  const protocol = useStreamProtocol(stream, { draft, options }, (kind, previous) => {
    setDraft({ ...(previous?.draft ?? initial), name: draft.name, address: draft.address })
    setOptions(previous?.options ?? { transport: kind, security: kind, publicKey: '' })
  })
  const { selected, reality } = outboundSelection(item, protocol?.value, options)
  const mode = transportOptions(selected, props.direction)
  const [pending, setPending] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial) || JSON.stringify(options) !== JSON.stringify(defaults)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])

  const invalid = invalidEndpointAddress(draft.address, mode.outbound)
  const group = reality && props.onStageReality ? realityOutbound(draft.name.trim(), {
    protocol: 'reality', endpoint: draft.address, public_key: options.publicKey, sni: draft.sni, user_id: draft.uuid,
  }) : null
  const valid = reality ? !!group : !mode.create || validNewEndpoint(draft, mode)
  const ready = !pending && dirty && !invalid && !!draft.name.trim() && valid
  const change: ChangeField = (key, value) => setDraft(previous => ({ ...previous, [key]: value }))

  async function submit() {
    if (!ready) return
    setPending(true)
    try {
      const accepted = group ? await props.onStageReality?.(group)
        : await onStage(endpointChange(draft, { item: selected, direction: props.direction }, mode.create))
      if (accepted) onClose()
    } finally { setPending(false) }
  }

  return <EndpointForm direction={props.direction} creating={mode.create} isDialogOpen onOpenChange={open => { if (!open && !pending) onClose() }}
    protocol={protocol ? undefined : endpointLabels[item.kind]} description={transportDescription(mode)} showDescription={!protocol}
    initialData={{ ...initial, options: defaults }} getCurrentData={() => ({ ...draft, options })}
    disabled={!ready} onSubmit={submit}>
    <fieldset disabled={pending} className="space-y-3 text-sm">
      <EndpointIdentity protocol={protocol} disabled={pending}
        name={{ value: draft.name, disabled: !mode.create, onChange: name => change('name', name) }} />
      <EndpointFields {...{ mode, draft, change, invalid, initial, pending, reality }} includeAddress>
        {protocol && <OutboundSelectors protocol={protocol.value} options={options} onChange={setOptions}
          pending={pending} allowReality={!!props.onStageReality} />}
      </EndpointFields>
    </fieldset>
  </EndpointForm>
}
