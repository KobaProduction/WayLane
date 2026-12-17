
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { useEffect } from 'react'
import type { Outbound } from '@waylane/xray-config-kit'
import { flattenOutboundSettings } from '../../lib/outbound-editor-json'
import { outboundVlessVisionFlowAllowed, outboundStreamTransportName, vlessVisionFlowIncompatibleWithStreamSecurity } from '../../lib/outbound-stream-dynamic'
import { vlessFlowSelectValues, vlessVisionFlowHintShown } from '../../lib/xdrive-fields'
import { FieldRow } from './outbound-field-row'
import { PROXY_ENDPOINT_PROTOCOLS, getOutboundStreamSettingsRecord, normalizeOutboundStreamSecurity,
  hasVlessReverseSettings, vlessReverseTagFromSettings, patchOutboundWithSettingsMerge } from './outbound-section-values'

interface OutboundProxyEndpointSectionProps {
  ob: Outbound
  patchOutbound: (next: Outbound) => void
  t: (key: string, opts?: Record<string, unknown>) => string
}

const VLESS_FLOW_OPTIONS = ['xtls-rprx-vision', 'xtls-rprx-vision-udp443'] as const

const VMESS_SECURITY_OPTIONS = ['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none', 'zero'] as const

function useCompatibleVlessFlow({ ob, patchOutbound }: OutboundProxyEndpointSectionProps, flat: Record<string, unknown>, streamSecForFlow: string) {
  const p = ob.protocol
  const flowStr = String(flat.flow ?? '').trim()
  useEffect(() => {
    if (p !== 'vless') return
    if (!vlessVisionFlowIncompatibleWithStreamSecurity(streamSecForFlow, flowStr)) return
    patchOutboundWithSettingsMerge(ob, patchOutbound, s => ({ ...s, flow: '' }))
  }, [p, ob, flowStr, streamSecForFlow, patchOutbound])
}

type EndpointFields = OutboundProxyEndpointSectionProps & { flat: Record<string, unknown> }

function ServerEndpointFields({ ob, patchOutbound, t, flat }: EndpointFields) {
  const address = String(flat.address ?? '')
  const portStr = flat.port != null && flat.port !== '' ? String(flat.port) : ''
  return <>
        <FieldRow label={t('coreEditor.field.serverAddress', { defaultValue: 'Address' })}>
          <Input
            key={`a-${address}`}
            dir="ltr"
            className="h-10 text-sm"
            placeholder="example.com"
            defaultValue={address}
            onBlur={e => {
              const v = e.target.value.trim()
              patchOutboundWithSettingsMerge(ob, patchOutbound, s => ({ ...s, address: v || undefined }))
            }}
          />
        </FieldRow>
        <FieldRow label={t('coreEditor.field.port', { defaultValue: 'Port' })}>
          <Input
            key={`p-${portStr}`}
            type="number"
            dir="ltr"
            inputMode="numeric"
            className="h-10 text-sm"
            placeholder="443"
            defaultValue={portStr}
            onBlur={e => {
              const v = e.target.value.trim()
              const n = Number(v)
              patchOutboundWithSettingsMerge(ob, patchOutbound, s => ({
                ...s,
                port: v === '' ? undefined : Number.isFinite(n) ? n : s.port,
              }))
            }}
          />
        </FieldRow>
  </>
}

function VlessEndpointFields({ ob, patchOutbound, t, flat }: EndpointFields) {
  const id = String(flat.id ?? '')
  const encryption = String(flat.encryption ?? 'none')
  const flow = typeof flat.flow === 'string' ? flat.flow : ''
  const streamRec = getOutboundStreamSettingsRecord(ob)
  const vlessVisionFlowsOk = outboundVlessVisionFlowAllowed(normalizeOutboundStreamSecurity(streamRec?.security))
  const streamTransport = outboundStreamTransportName(streamRec)
  const flowOptions = vlessFlowSelectValues(streamTransport, flow, vlessVisionFlowsOk ? VLESS_FLOW_OPTIONS : [])
  return (
          <>
            <FieldRow label={t('coreEditor.field.uuid', { defaultValue: 'UUID' })} wide>
              <Input
                key={`id-${id}`}
                dir="ltr"
                className="h-10 text-sm"
                placeholder="00000000-0000-0000-0000-000000000000"
                defaultValue={id}
                onBlur={e => {
                  const v = e.target.value.trim()
                  patchOutboundWithSettingsMerge(ob, patchOutbound, s => ({ ...s, id: v || undefined }))
                }}
              />
            </FieldRow>
            <FieldRow label={t('coreEditor.field.encryption', { defaultValue: 'Encryption' })} wide>
              <Input
                key={`enc-${encryption}`}
                dir="ltr"
                className="h-10 w-full min-w-0 text-xs"
                placeholder="none"
                defaultValue={encryption}
                onBlur={e => {
                  const v = e.target.value.trim() === '' ? 'none' : e.target.value
                  patchOutboundWithSettingsMerge(ob, patchOutbound, s => ({ ...s, encryption: v }))
                }}
              />
            </FieldRow>
            <FieldRow label={t('coreEditor.field.flow', { defaultValue: 'Flow' })} wide>
              <Select
                dir="ltr"
                value={vlessVisionFlowsOk || !(VLESS_FLOW_OPTIONS as readonly string[]).includes(flow) ? flow || '__none' : '__none'}
                onValueChange={v =>
                  patchOutboundWithSettingsMerge(ob, patchOutbound, s => ({
                    ...s,
                    flow: v === '__none' ? '' : v,
                  }))
                }
              >
                <SelectTrigger className="mb-2 h-10 w-full min-w-0" dir="ltr">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent dir="ltr">
                  <SelectItem value="__none">{t('coreEditor.outbound.flowDefault', { defaultValue: 'Default (none)' })}</SelectItem>
                  {flowOptions.map(f => (
                    <SelectItem key={f} value={f}>
                      {f}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {vlessVisionFlowHintShown(streamTransport, vlessVisionFlowsOk) ? (
                <p className="text-muted-foreground text-xs">
                  {t('coreEditor.outbound.flowVisionRequiresTls', {
                    defaultValue: 'Vision flows require stream security TLS or REALITY (not “none”).',
                  })}
                </p>
              ) : null}
            </FieldRow>
          </>
  )
}

function VmessEndpointFields({ ob, patchOutbound, t, flat }: EndpointFields) {
  const id = String(flat.id ?? '')
  const alterIdStr = flat.alterId != null && flat.alterId !== '' ? String(flat.alterId) : '0'
  const security = typeof flat.security === 'string' && flat.security ? flat.security : 'auto'
  return (
          <>
            <FieldRow label={t('coreEditor.field.uuid', { defaultValue: 'UUID' })} wide>
              <Input
                key={`vid-${id}`}
                dir="ltr"
                className="h-10 text-sm"
                placeholder="00000000-0000-0000-0000-000000000000"
                defaultValue={id}
                onBlur={e => {
                  const v = e.target.value.trim()
                  patchOutboundWithSettingsMerge(ob, patchOutbound, s => ({ ...s, id: v || undefined }))
                }}
              />
            </FieldRow>
            <FieldRow label={t('coreEditor.field.alterId', { defaultValue: 'Alter ID' })}>
              <Input
                key={`alt-${alterIdStr}`}
                type="number"
                dir="ltr"
                inputMode="numeric"
                className="h-10 text-sm"
                defaultValue={alterIdStr}
                onBlur={e => {
                  const v = e.target.value.trim()
                  const n = Number(v)
                  patchOutboundWithSettingsMerge(ob, patchOutbound, s => ({
                    ...s,
                    alterId: v === '' ? 0 : Number.isFinite(n) ? n : s.alterId,
                  }))
                }}
              />
            </FieldRow>
            <FieldRow label={t('coreEditor.field.security', { defaultValue: 'Security' })} wide>
              <Select
                dir="ltr"
                value={VMESS_SECURITY_OPTIONS.includes(security as (typeof VMESS_SECURITY_OPTIONS)[number]) ? security : 'auto'}
                onValueChange={v => patchOutboundWithSettingsMerge(ob, patchOutbound, s => ({ ...s, security: v }))}
              >
                <SelectTrigger className="h-10 w-full min-w-0" dir="ltr">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent dir="ltr">
                  {VMESS_SECURITY_OPTIONS.map(sv => (
                    <SelectItem key={sv} value={sv}>
                      {sv}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FieldRow>
          </>
  )
}

function PasswordEndpointFields({ ob, patchOutbound, t, flat }: EndpointFields) {
  const p = ob.protocol
  const password = String(flat.password ?? '')
  const method = String(flat.method ?? 'aes-256-gcm')
  return (
          <>
            {p === 'shadowsocks' && (
              <FieldRow label={t('coreEditor.field.method', { defaultValue: 'Method' })}>
                <Input
                  key={`m-${method}`}
                  dir="ltr"
                  className="h-10 text-sm"
                  placeholder="aes-256-gcm"
                  defaultValue={method}
                  onBlur={e => {
                    const v = e.target.value.trim()
                    patchOutboundWithSettingsMerge(ob, patchOutbound, s => ({ ...s, method: v || undefined }))
                  }}
                />
              </FieldRow>
            )}
            <FieldRow label={t('coreEditor.field.password', { defaultValue: 'Password' })} wide={p === 'trojan'}>
              <Input
                key={`pw-${password}`}
                dir="ltr"
                type="password"
                autoComplete="new-password"
                className="h-10 text-sm"
                defaultValue={password}
                onBlur={e => {
                  const v = e.target.value
                  patchOutboundWithSettingsMerge(ob, patchOutbound, s => ({ ...s, password: v || undefined }))
                }}
              />
            </FieldRow>
          </>
  )
}

function ReverseOutboundNotice({ flat, t }: Pick<EndpointFields, 'flat' | 't'>) {
    const reverseTag = vlessReverseTagFromSettings(flat)
    return (
      <div className="rounded-md border p-4">
        <p className="text-sm font-medium">{t('coreEditor.outbound.reverseSection', { defaultValue: 'Reverse proxy' })}</p>
        <p className="text-muted-foreground mt-2 text-xs">
          {t('coreEditor.outbound.reverseHint', {
            defaultValue: reverseTag
              ? `Traffic routed to this outbound is forwarded through reverse tag "${reverseTag}".`
              : 'Set a reverse tag below. VLESS reverse mode does not use address, port, UUID, or encryption fields.',
          })}
        </p>
      </div>
    )
}

export function OutboundProxyEndpointSection(props: OutboundProxyEndpointSectionProps) {
  const { ob, t } = props
  const p = ob.protocol
  const flat = flattenOutboundSettings(ob)
  const streamRec = getOutboundStreamSettingsRecord(ob)
  useCompatibleVlessFlow(props, flat, normalizeOutboundStreamSecurity(streamRec?.security))
  if (!PROXY_ENDPOINT_PROTOCOLS.has(p)) return null
  if (p === 'vless' && hasVlessReverseSettings(flat)) return <ReverseOutboundNotice flat={flat} t={t} />
  return (
    <div className="rounded-md border p-4">
      <p className="mb-4 text-sm font-medium">{t('coreEditor.outbound.endpointSection', { defaultValue: 'Remote server' })}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <ServerEndpointFields {...props} flat={flat} />
        {p === 'vless' && <VlessEndpointFields {...props} flat={flat} />}
        {p === 'vmess' && <VmessEndpointFields {...props} flat={flat} />}
        {(p === 'trojan' || p === 'shadowsocks') && <PasswordEndpointFields {...props} flat={flat} />}
      </div>
    </div>
  )
}
