import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import type { BlazeInboundChange } from '../../lib/blaze-document-draft'
import { streamProtocol, type StreamSelection } from '../../model/blaze/inbound-protocol'
import { streamProtocols, securityChoices } from '../../model/blaze/endpoint-selection'
import { useStreamProtocol } from './use-stream-protocol'
import { EndpointIdentity, type ProtocolField } from '../shared/endpoint-identity'
import type { StreamProtocol } from '../../model/endpoint-catalog'
import { EndpointForm } from '../shared/endpoint-form'
import { StreamSelectors } from '../shared/stream-selectors'
import { transportOptions } from '../../lib/stream-options'
import { EndpointFields } from './endpoint-fields'
import { RealityFields } from './reality-editor'
import { XhttpFields } from './xhttp-editor'
import { accessReplacement, newStreamDraft, streamChange, streamValidation, tcpMode, type StreamDraft } from '../../model/blaze/stream-inbound-draft'

type FormState = {
  selection: StreamSelection
  draft: StreamDraft
  setDraft: Dispatch<SetStateAction<StreamDraft>>
  saving: boolean
}

function InboundSelectors({ selection, draft, setDraft, saving }: FormState) {
  const { t } = useTranslation()
  const protocol = streamProtocol(selection.kind)
  const xhttp = draft.kind === 'xhttp'
  return <StreamSelectors disabled={saving}
    transport={{
      value: xhttp ? 'xhttp' : 'tcp',
      options: transportOptions(protocol === 'vless' ? ['tcp', 'xhttp'] : ['tcp']),
      onValueChange: value => setDraft(old => ({ ...old, kind: value === 'xhttp' ? 'xhttp' : old.tcp })),
    }}
    security={xhttp ? undefined : {
      value: draft.tcp, options: securityChoices(protocol, t('coreEditor.blaze.noSecurity')),
      onValueChange: kind => setDraft(old => ({ ...old, kind, tcp: kind })),
    }} />
}

function StreamAddress({ selection, draft, setDraft, protocol }: FormState & { protocol?: ProtocolField<StreamProtocol> }) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  return <>
    <EndpointIdentity protocol={protocol} name={{
      value: draft.name, disabled: selection.item !== 'new', maxLength: draft.kind === 'xhttp' ? 64 : 123,
      onChange: name => setDraft(old => ({ ...old, name })),
    }} />
    <div className="grid grid-cols-[minmax(0,1fr)_110px] gap-3">
      <label className="block space-y-1"><span>{tr(draft.kind === 'xhttp' ? 'xhttpBind' : 'listenHost')}</span>
        <Input dir="ltr" value={draft.bindHost} onChange={event => setDraft({ ...draft, bindHost: event.target.value.trim() })} />
      </label>
      <label className="block space-y-1"><span>{tr('realityPort')}</span>
        <Input dir="ltr" inputMode="numeric" value={draft.port} onChange={event => setDraft({ ...draft, port: event.target.value })} />
      </label>
    </div>
  </>
}

function StreamFields({ selection, draft, setDraft, saving, initial }: FormState & { initial: StreamDraft }) {
  if (draft.kind === 'reality') return <RealityFields draft={draft.reality} saving={saving}
    item={selection.kind === 'reality' ? selection.item : undefined}
    setDraft={change => setDraft(old => ({ ...old, reality: typeof change === 'function' ? change(old.reality) : change }))} />
  if (draft.kind === 'xhttp') return <XhttpFields path={draft.path}
    item={selection.kind === 'xhttp' ? selection.item : undefined}
    onChange={path => setDraft(old => ({ ...old, path }))} />
  return <EndpointFields mode={tcpMode(selection, draft)} draft={draft.endpoint} initial={initial.endpoint}
    invalid={false} pending={saving} change={(key, value) => setDraft(old => ({
      ...old, endpoint: { ...old.endpoint, [key]: value },
    }))} />
}

export function StreamInboundDialog({ selection: original, onClose, onStage, onDirtyChange }: {
  selection: StreamSelection
  onClose: () => void
  onStage: (change: BlazeInboundChange) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const [initial] = useState(() => newStreamDraft(original))
  const [draft, setDraft] = useState(initial)
  const protocol = useStreamProtocol(original.item === 'new' ? streamProtocol(original.kind) : null, draft, (kind, previous) => {
    const { name, bindHost, port } = draft
    setDraft({ ...(previous ?? newStreamDraft({ kind, item: 'new' })), name, bindHost, port })
  })
  const selection: StreamSelection = protocol ? { kind: protocol.value, item: 'new' } : original
  const [confirming, setConfirming] = useState(false)
  const [saving, setSaving] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange(false), [onDirtyChange])
  const change = streamChange(selection, draft)
  const unchanged = selection.item !== 'new' && JSON.stringify(change) === JSON.stringify(streamChange(selection, initial))
  const canStage = dirty && !unchanged && !saving && !!change
  const switched = selection.item !== 'new' && selection.kind !== draft.kind
  const replacement = accessReplacement(change)
  const fields = { selection, draft, setDraft, saving }
  async function submit() {
    if (!canStage) return
    if (replacement && !confirming) return setConfirming(true)
    const request = replacement && change.operation === 'inbound_switch'
      ? { ...change, confirm_access_replacement: true as const } : change
    setSaving(true)
    try {
      if (await onStage(request)) onClose()
    } finally { setSaving(false) }
  }
  return <EndpointForm direction="inbound" creating={selection.item === 'new'} isDialogOpen onOpenChange={open => { if (!open && !saving) onClose() }}
    protocol={protocol ? undefined : streamProtocols[streamProtocol(selection.kind)]}
    initialData={initial} getCurrentData={() => draft}
    submitLabel={replacement ? t(confirming ? 'coreEditor.blaze.switchConfirm' : 'coreEditor.blaze.switchReview') : undefined}
    disabled={!canStage} onSubmit={submit}>
    {confirming && replacement ? <section role="alert" className="space-y-3 text-sm">
      <strong className="break-all">{draft.name}</strong>
      <p>{t('coreEditor.blaze.' + replacement)}</p>
      <p>{t('coreEditor.blaze.switchCredentialsLost')}</p>
      {selection.kind === 'reality' && <p>{t('coreEditor.blaze.inboundRealitySwitchNotice')}</p>}
      <Button type="button" disabled={saving} variant="outline" onClick={() => setConfirming(false)}>
        {t('coreEditor.blaze.switchBack')}
      </Button>
    </section> :
    <fieldset disabled={saving} className="min-w-0 space-y-4 text-sm">
      <StreamAddress {...fields} protocol={protocol} />
      <InboundSelectors {...fields} />
      {switched && !replacement && <p role="status" className="text-sm text-amber-600 dark:text-amber-400">
        {t('coreEditor.blaze.inboundSwitchNotice')}
      </p>}
      <StreamFields {...fields} initial={initial} />
      {dirty && !change && <p role="status" className="text-xs text-muted-foreground">
        {t('coreEditor.blaze.' + streamValidation(selection, draft))}
      </p>}
    </fieldset>}
  </EndpointForm>
}
