
import { Input } from '@/shared/ui/input'
import { Separator } from '@/shared/ui/separator'
import { Switch } from '@/shared/ui/switch'
import { TcpHeaderObfuscationForm } from '../shared/tcp-header-obfuscation-form'
import { XrayStreamSockoptFields } from '../shared/xray-stream-sockopt-editor'
import { SlidersHorizontal } from 'lucide-react'
import { XdriveSettingsFields } from './xdrive-settings-fields'
import { FieldRow } from './outbound-field-row'
import type { StreamParts } from './outbound-stream-settings-model'

function WebsocketFields({ props, model }: StreamParts) {
  const { obStreamSettings, t } = props
  const { streamNetwork, wsPath, wsHost, patchStreamSettings } = model
  if (streamNetwork !== 'ws') return null
  return (
            <>
              <Separator className="sm:col-span-2" />
              <p className="text-muted-foreground text-xs font-semibold tracking-wide uppercase sm:col-span-2">{t('coreEditor.outbound.wsSettings', { defaultValue: 'WebSocket Settings' })}</p>

              <FieldRow label={t('coreEditor.field.path', { defaultValue: 'Path' })}>
                <Input
                  key={wsPath}
                  dir="ltr"
                  className="h-10 w-full min-w-0 text-xs"
                  placeholder="/ws"
                  defaultValue={wsPath}
                  onBlur={e => {
                    const ws = (obStreamSettings?.wsSettings as Record<string, unknown>) ?? {}
                    patchStreamSettings({ wsSettings: { ...ws, path: e.target.value || undefined } })
                  }}
                />
              </FieldRow>

              <FieldRow label={t('coreEditor.field.host', { defaultValue: 'Host Header' })}>
                <Input
                  key={wsHost}
                  dir="ltr"
                  className="h-10 w-full min-w-0 text-xs"
                  placeholder="example.com"
                  defaultValue={wsHost}
                  onBlur={e => {
                    const ws = (obStreamSettings?.wsSettings as Record<string, unknown>) ?? {}
                    const headers = { ...((ws.headers as Record<string, unknown>) ?? {}) }
                    if (e.target.value) headers.Host = e.target.value
                    else delete headers.Host
                    patchStreamSettings({ wsSettings: { ...ws, headers: Object.keys(headers).length ? headers : undefined } })
                  }}
                />
              </FieldRow>
            </>
  )
}

function GrpcFields({ props, model }: StreamParts) {
  const { obStreamSettings, t } = props
  const { streamNetwork, grpcServiceName, patchStreamSettings } = model
  if (streamNetwork !== 'grpc') return null
  return (
            <>
              <Separator className="sm:col-span-2" />
              <p className="text-muted-foreground text-xs font-semibold tracking-wide uppercase sm:col-span-2">{t('coreEditor.outbound.grpcSettings', { defaultValue: 'gRPC Settings' })}</p>
              <FieldRow label={t('coreEditor.field.serviceName', { defaultValue: 'Service Name' })} wide>
                <Input
                  key={grpcServiceName}
                  dir="ltr"
                  className="h-10 w-full min-w-0 text-xs"
                  placeholder="GunService"
                  defaultValue={grpcServiceName}
                  onBlur={e => {
                    const grpc = (obStreamSettings?.grpcSettings as Record<string, unknown>) ?? {}
                    patchStreamSettings({ grpcSettings: { ...grpc, serviceName: e.target.value || undefined } })
                  }}
                />
              </FieldRow>
            </>
  )
}

function XhttpFields({ props, model }: StreamParts) {
  const { obStreamSettings, t } = props
  const { streamNetwork, xhttpPath, xhttpSettingsKey, patchStreamSettings } = model
  if (streamNetwork !== 'xhttp' && streamNetwork !== 'splithttp') return null
  return (
            <>
              <Separator className="sm:col-span-2" />
              <p className="text-muted-foreground text-xs font-semibold tracking-wide uppercase sm:col-span-2">{t('coreEditor.outbound.xhttpSettings', { defaultValue: 'XHTTP Settings' })}</p>
              <FieldRow label={t('coreEditor.field.path', { defaultValue: 'Path' })} wide>
                <Input
                  key={xhttpPath}
                  dir="ltr"
                  className="h-10 w-full min-w-0 text-xs"
                  placeholder="/"
                  defaultValue={xhttpPath}
                  onBlur={e => {
                    const cur = (obStreamSettings?.[xhttpSettingsKey] as Record<string, unknown>) ?? {}
                    patchStreamSettings({ [xhttpSettingsKey]: { ...cur, path: e.target.value || undefined } })
                  }}
                />
              </FieldRow>
            </>
  )
}

function toggleTcpHeader(tcpSettings: Record<string, unknown> | undefined, checked: boolean) {
  const cur = tcpSettings ?? {}
  if (checked) return { ...cur, header: {
    type: 'http',
    request: { version: '1.1', method: 'GET', path: ['/'], headers: {} },
    response: { version: '1.1', status: '200', reason: 'OK', headers: {} },
  } }
  const next = { ...cur }
  delete next.header
  return Object.keys(next).length ? next : undefined
}

function TcpFields({ props, model }: StreamParts) {
  const { t } = props
  const { streamSectionNetwork, isTcpObfEnabled, tcpSettings, tcpHeader, patchStreamSettings } = model
  if (streamSectionNetwork !== 'tcp') return null
  return (
            <>
              <Separator className="sm:col-span-2" />
              <div className="flex flex-col gap-3 sm:col-span-2">
                <div className="flex items-center justify-between rounded-lg border px-3 py-2.5">
                  <div>
                    <p className="text-sm font-medium">{t('coreEditor.inbound.tcp.httpObfuscation', { defaultValue: 'HTTP Obfuscation' })}</p>
                    <p className="text-muted-foreground text-xs">
                      {t('coreEditor.inbound.tcp.httpObfuscationHint', {
                        defaultValue: 'Disguise traffic as HTTP requests',
                      })}
                    </p>
                  </div>
                  <Switch
                    checked={isTcpObfEnabled}
                    onCheckedChange={checked => patchStreamSettings({ tcpSettings: toggleTcpHeader(tcpSettings, checked) })}
                  />
                </div>
                {isTcpObfEnabled && tcpHeader != null && typeof tcpHeader === 'object' && !Array.isArray(tcpHeader) && (
                  <TcpHeaderObfuscationForm
                    currentValue={tcpHeader as Record<string, unknown>}
                    onValueChange={next => {
                      patchStreamSettings({ tcpSettings: { ...(tcpSettings ?? {}), header: next } })
                    }}
                  />
                )}
              </div>
            </>
  )
}

function XdriveFields({ props, model }: StreamParts) {
  const { streamIssues, onInvalidInputsChange, t } = props
  const { streamNetwork, xdriveSettings, patchStreamSettings } = model
  if (streamNetwork !== 'xdrive') return null
  return (
            <>
              <Separator className="sm:col-span-2" />
              <XdriveSettingsFields
                value={xdriveSettings}
                onChange={next => patchStreamSettings({ xdriveSettings: next })}
                issues={streamIssues}
                onInvalidInputsChange={onInvalidInputsChange}
                t={t}
                shownElsewhere={['transport', 'security']}
              />
            </>
  )
}

export function OutboundTransportFields(parts: StreamParts) {
  return <>
    <WebsocketFields {...parts} />
    <GrpcFields {...parts} />
    <XhttpFields {...parts} />
    <TcpFields {...parts} />
    <XdriveFields {...parts} />
  </>
}

export function StreamSocketOptions({ props, model }: StreamParts) {
  const { t, dialerProxyTagOptions } = props
  const { sockoptValue, patchStreamSettings } = model
  return <>
          <Separator className="sm:col-span-2" />
          <div className="flex flex-col gap-3 sm:col-span-2">
            <div className="text-muted-foreground flex items-center gap-2 text-xs font-semibold tracking-wide uppercase">
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{t('coreEditor.sockopt.section')}</span>
            </div>
            <XrayStreamSockoptFields
              variant="outbound"
              value={sockoptValue}
              onChange={next =>
                patchStreamSettings({
                  sockopt: next === undefined ? undefined : next,
                })
              }
              t={t}
              dialerProxyTags={dialerProxyTagOptions}
            />
          </div>
  </>
}
