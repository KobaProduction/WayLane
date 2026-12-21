import type { BlazeInboundChange } from '../../lib/blaze-document-draft'
import { isStreamEndpoint, listenerAddress, streamProtocol, type StreamSelection, type StreamVariant } from './inbound-protocol'
import { endpointChange, initialEndpoint, invalidEndpointAddress, transportOptions, validNewEndpoint } from './endpoint-draft'
import { initialNativeRealityDraft, nativeRealityRequest, validNativeRealityDraft } from './native-reality-fields'
import { emptyXhttpDraft, validXhttpDraft } from './xhttp-fields'

export function newStreamDraft(selection: StreamSelection) {
  const { bindHost, port } = listenerAddress(selection)
  const name = selection.item === 'new' ? '' : selection.item.name
  return {
    kind: selection.kind as StreamVariant,
    tcp: selection.kind === 'xhttp' ? 'vless' as const : selection.kind,
    name, bindHost, port,
    path: selection.kind === 'xhttp' ? selection.item.path : emptyXhttpDraft.path,
    reality: initialNativeRealityDraft(selection.kind === 'reality' ? selection.item : 'new'),
    endpoint: initialEndpoint({ kind: streamProtocol(selection.kind), name, address: `${bindHost}:${port}` }, false),
  }
}

export type StreamDraft = ReturnType<typeof newStreamDraft>

export function tcpMode(selection: StreamSelection, draft: StreamDraft) {
  const kind = isStreamEndpoint(draft.kind) ? draft.kind : 'vless'
  const reuse = selection.item !== 'new' && isStreamEndpoint(selection.kind)
  const mode = transportOptions({ kind, name: reuse ? draft.name : undefined }, 'inbound')
  return { ...mode, pair: mode.tls && (!reuse || selection.kind !== kind) }
}

export function streamValidation(selection: StreamSelection, draft: StreamDraft) {
  if (draft.kind === 'xhttp') return 'xhttpValidation'
  if (draft.kind === 'reality') return 'realityValidation'
  const { certificate, private_key } = draft.endpoint
  if (tcpMode(selection, draft).pair && (!certificate.trim() || !private_key.trim())) return 'inboundTlsRequired'
  return 'inboundIncomplete'
}

function tcpChange(selection: StreamSelection, draft: StreamDraft) {
  if (!isStreamEndpoint(draft.kind)) return null
  const mode = tcpMode(selection, draft)
  const address = `${draft.bindHost}:${draft.port}`
  const fields = { ...draft.endpoint, name: draft.name, address }
  if (!mode.pair) { fields.certificate = ''; fields.private_key = '' }
  if (!draft.bindHost || !/^\d+$/.test(draft.port) || invalidEndpointAddress(address, false)) return null
  if (mode.create && !validNewEndpoint(fields, mode)) return null
  if (mode.pair && (!fields.certificate.trim() || !fields.private_key.trim())) return null
  const create = selection.item === 'new' || selection.kind !== draft.kind
  const payload = endpointChange(fields, { item: { kind: draft.kind }, direction: 'inbound' }, create)
  return { ...payload, direction: 'inbound' as const }
}

function transportChange(selection: StreamSelection, draft: StreamDraft) {
  const { name, bindHost, port, path } = draft
  const create = selection.item === 'new' || selection.kind !== draft.kind
  if (draft.kind === 'xhttp') {
    if (!validXhttpDraft({ name, bindHost, port, path }, create)) return null
    const base = { name, bind_host: bindHost, port: Number(port), path }
    return create ? { operation: 'xhttp_create' as const, ...base } : { operation: 'xhttp_update' as const, ...base }
  }
  if (draft.kind === 'reality') {
    const reality = { ...draft.reality, name, bindHost, port }
    if (!validNativeRealityDraft(reality, create)) return null
    return create ? { operation: 'reality_create' as const, ...nativeRealityRequest(reality, true) }
      : { operation: 'reality_update' as const, name, ...nativeRealityRequest(reality, false) }
  }
  return tcpChange(selection, draft)
}

export function accessReplacement(change: BlazeInboundChange | null) {
  if (change?.operation !== 'inbound_switch') return null
  const { previous, target } = change
  if (target.operation === 'xhttp_create') return 'switchToXhttp'
  if (target.operation === 'reality_create') return target.managed_users ? 'switchToManagedReality' : 'switchToStaticReality'
  return previous === 'xhttp' || previous === 'reality' ? 'switchToStaticTcp' : null
}

export function streamChange(selection: StreamSelection, draft: StreamDraft): BlazeInboundChange | null {
  if (!draft.name.trim() || draft.name !== draft.name.trim() || streamProtocol(draft.kind) !== streamProtocol(selection.kind)) return null
  const target = transportChange(selection, draft)
  if (!target || selection.item === 'new' || draft.kind === selection.kind) return target
  if (target.operation === 'reality_update' || target.operation === 'xhttp_update') return null
  return { operation: 'inbound_switch', name: selection.item.name, previous: selection.kind, target }
}
