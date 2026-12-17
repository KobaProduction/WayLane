
import { useEffect, useMemo } from 'react'
import type { Outbound } from '@waylane/xray-config-kit'
import type { UseFormReturn } from 'react-hook-form'
import {
  getOutboundStreamNetworkSelectValues, outboundStreamNetworkCompatibleWithReality, outboundStreamSectionNetwork,
  outboundStreamTransportName, outboundWithStreamNetwork, vlessVisionFlowIncompatibleWithStreamSecurity,
} from '../../lib/outbound-stream-dynamic'
import { flattenOutboundSettings, normalizeSettingsFromEditor, stripEmptyStreamSettingsFromRecord } from '../../lib/outbound-editor-json'
import { isPlainObject, type StreamFieldIssue } from '../../lib/stream-form-fields'
import { normalizeOutboundStreamSecurity } from './outbound-section-values'
import type { OutboundText } from './outbound-required-fields'

export interface OutboundStreamSettingsAccordionProps {
  ob: Outbound
  obStreamSettings: Record<string, unknown> | null
  form: UseFormReturn<Record<string, string>>
  patchOutbound: (next: Outbound) => void
  t: OutboundText
  dialerProxyTagOptions: readonly string[]
  /** Kit issues the MASQUE and XDrive forms own (`streamFieldIssuesForOutbound`, `[]` for other outbounds). */
  streamIssues: readonly StreamFieldIssue[]
  /** Inputs of the XDrive box holding text that does not parse (`[]` once it unmounts). */
  onInvalidInputsChange: (fields: readonly string[]) => void
}

type Stream = Record<string, unknown>
type StreamProps = OutboundStreamSettingsAccordionProps

function rawStream(ob: Outbound): Stream {
  return (ob as { streamSettings?: Stream }).streamSettings ?? {}
}

function patchedOutboundStream(ob: Outbound, streamSettings: Stream) {
  return stripEmptyStreamSettingsFromRecord({ ...(ob as Record<string, unknown>), streamSettings }) as Outbound
}

function removeRealitySettings(stream: Stream) {
  const next: Stream = { ...stream, security: 'tls' }
  delete next.realitySettings
  return next
}

function useUnsupportedRealityFallback({ ob, patchOutbound }: StreamProps, streamSecurity: string, realityTransportOk: boolean) {
  useEffect(() => {
    if (streamSecurity !== 'reality' || realityTransportOk) return
    patchOutbound(patchedOutboundStream(ob, removeRealitySettings(rawStream(ob))))
  }, [ob, patchOutbound, realityTransportOk, streamSecurity])
}

function removeVlessVisionFlow(outbound: Outbound, original: Outbound) {
  if (original.protocol !== 'vless') return outbound
  const flat = flattenOutboundSettings(original)
  if (!vlessVisionFlowIncompatibleWithStreamSecurity('none', String(flat.flow ?? ''))) return outbound
  return { ...outbound, settings: normalizeSettingsFromEditor('vless', { ...flat, flow: '' }) } as Outbound
}

function noStreamSecurity(ob: Outbound) {
  const stream: Stream = { ...rawStream(ob), security: 'none' }
  delete stream.tlsSettings
  delete stream.realitySettings
  return removeVlessVisionFlow(patchedOutboundStream(ob, stream), ob)
}

function streamSecurityPatch(security: string, streamNetwork: string): Stream | null {
  if (security === 'tls') return { security: 'tls', realitySettings: undefined }
  if (security !== 'reality') return null
  return {
    ...(!outboundStreamNetworkCompatibleWithReality(streamNetwork) ? { network: 'tcp' } : {}),
    security: 'reality',
    tlsSettings: undefined,
  }
}

function networkChanged(ob: Outbound, security: string, network: string) {
  const next = outboundWithStreamNetwork(ob as Record<string, unknown>, network)
  if (security === 'reality' && !outboundStreamNetworkCompatibleWithReality(network)) {
    next.streamSettings = removeRealitySettings(next.streamSettings as Stream)
  }
  return stripEmptyStreamSettingsFromRecord(next) as Outbound
}

function streamActions({ ob, patchOutbound }: StreamProps, streamSecurity: string, streamNetwork: string) {
  const patchStreamSettings = (patch: Stream) => {
    const merged = { ...rawStream(ob), ...patch }
    for (const key of Object.keys(merged)) {
      if (merged[key] === undefined) delete merged[key]
    }
    patchOutbound(patchedOutboundStream(ob, merged))
  }
  return {
    patchStreamSettings,
    patchTls: (patch: Stream) => patchStreamSettings({ tlsSettings: { ...rawStream(ob).tlsSettings as Stream, ...patch } }),
    patchReality: (patch: Stream) => patchStreamSettings({ realitySettings: { ...rawStream(ob).realitySettings as Stream, ...patch } }),
    changeNetwork: (network: string) => patchOutbound(networkChanged(ob, streamSecurity, network)),
    changeSecurity: (value: string) => applyStreamSecurity(ob, patchOutbound, patchStreamSettings, streamNetwork, value),
  }
}

function applyStreamSecurity(ob: Outbound, patchOutbound: StreamProps['patchOutbound'], patchStreamSettings: (patch: Stream) => void, network: string, value: string) {
  if (value === 'none') return patchOutbound(noStreamSecurity(ob))
  const patch = streamSecurityPatch(value, network)
  if (patch) patchStreamSettings(patch)
}

function useStreamSelection({ ob, obStreamSettings }: StreamProps) {
  const streamSecurity = normalizeOutboundStreamSecurity(obStreamSettings?.security)
  const rawNetwork = outboundStreamTransportName(obStreamSettings)
  const streamNetworkSelectValues = useMemo(() => getOutboundStreamNetworkSelectValues(streamSecurity, rawNetwork || 'tcp', ob.protocol), [streamSecurity, rawNetwork, ob.protocol])

  const streamNetwork = useMemo(() => {
    if (rawNetwork && streamNetworkSelectValues.includes(rawNetwork)) return rawNetwork
    return streamNetworkSelectValues.includes('tcp') ? 'tcp' : (streamNetworkSelectValues[0] ?? 'tcp')
  }, [rawNetwork, streamNetworkSelectValues])
  /** The network whose settings blocks show: a stored `raw` (Xray's name for tcp) keeps the TCP block. */
  const streamSectionNetwork = outboundStreamSectionNetwork(streamNetwork)

  const realityTransportOk = outboundStreamNetworkCompatibleWithReality(streamNetwork)
  return { streamSecurity, streamNetwork, streamNetworkSelectValues, streamSectionNetwork, realityTransportOk }
}

function protectedStreamFields(obStreamSettings: Stream | null, security: string) {
  const rawTls = obStreamSettings?.tlsSettings
  const rawReality = obStreamSettings?.realitySettings
  const tlsSettings = security === 'tls' && rawTls && typeof rawTls === 'object' ? rawTls as Stream : null
  const realitySettings = security === 'reality' && rawReality && typeof rawReality === 'object' ? rawReality as Stream : null
  const sockopt = obStreamSettings?.sockopt
  const sockoptValue = sockopt && typeof sockopt === 'object' && !Array.isArray(sockopt) ? sockopt as Stream : undefined
  return { tlsSettings, realitySettings, sockoptValue }
}

function transportSettings(obStreamSettings: Stream | null, streamNetwork: string) {
  const wsSettings = obStreamSettings?.wsSettings as Record<string, unknown> | undefined
  const wsPath = typeof wsSettings?.path === 'string' ? wsSettings.path : ''
  const wsHost = typeof (wsSettings?.headers as Record<string, unknown> | undefined)?.Host === 'string' ? ((wsSettings!.headers as Record<string, unknown>).Host as string) : ''

  const grpcSettings = obStreamSettings?.grpcSettings as Record<string, unknown> | undefined
  const grpcServiceName = typeof grpcSettings?.serviceName === 'string' ? grpcSettings.serviceName : ''

  const xhttpSettingsKey = streamNetwork === 'xhttp' ? 'xhttpSettings' : 'splithttpSettings'
  const xhttpSettingsRec = obStreamSettings?.[xhttpSettingsKey] as Record<string, unknown> | undefined
  const xhttpPath = typeof xhttpSettingsRec?.path === 'string' ? xhttpSettingsRec.path : ''

  const tcpSettings = obStreamSettings?.tcpSettings as Record<string, unknown> | undefined
  const tcpHeader = tcpSettings?.header
  const isTcpObfEnabled = tcpHeader != null && typeof tcpHeader === 'object' && !Array.isArray(tcpHeader) && (tcpHeader as Record<string, unknown>).type === 'http'
  const storedXdriveSettings = obStreamSettings?.xdriveSettings
  const xdriveSettings = isPlainObject(storedXdriveSettings) ? storedXdriveSettings : {}
  return { wsPath, wsHost, grpcServiceName, xhttpSettingsKey, xhttpPath, tcpSettings, tcpHeader, isTcpObfEnabled, xdriveSettings }
}

export function useOutboundStreamSettings(props: StreamProps) {
  const selection = useStreamSelection(props)
  const { streamNetwork, streamSecurity, realityTransportOk } = selection
  const { obStreamSettings } = props
  useUnsupportedRealityFallback(props, streamSecurity, realityTransportOk)
  return {
    ...selection,
    ...protectedStreamFields(obStreamSettings, streamSecurity),
    ...transportSettings(obStreamSettings, streamNetwork),
    ...streamActions(props, streamSecurity, streamNetwork),
  }
}

export type StreamParts = { props: StreamProps; model: ReturnType<typeof useOutboundStreamSettings> }
