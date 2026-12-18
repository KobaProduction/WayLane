
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Separator } from '@/shared/ui/separator'
import { Switch } from '@/shared/ui/switch'
import { XrayStreamSockoptFields } from '../shared/xray-stream-sockopt-editor'
import { pruneSockoptObject } from '../../lib/xray-stream-sockopt'
import { XrayStreamFinalmaskFields } from '@/entities/core-config'
import { stripSparseOutboundEnvelope } from '../../lib/outbound-editor-json'
import { streamIssueSetGained } from '../../lib/stream-form-fields'
import type { Outbound } from '@waylane/xray-config-kit'
import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { RefreshCw, Shield, SlidersHorizontal } from 'lucide-react'
import { FieldRow } from './outbound-field-row'
import { outboundSockoptValue, patchOutboundSockopt, outboundFinalmaskValue, finalmaskHasContent, patchOutboundFinalmask } from './outbound-section-values'

export function OutboundStackedAccordion({ streamBlockingKey, children }: { streamBlockingKey: string; children: ReactNode }) {
  const [openItems, setOpenItems] = useState<string[]>(() => (streamIssueSetGained('', streamBlockingKey) ? ['stream'] : []))
  const previousBlockingKey = useRef(streamBlockingKey)
  useEffect(() => {
    const gained = streamIssueSetGained(previousBlockingKey.current, streamBlockingKey)
    previousBlockingKey.current = streamBlockingKey
    if (gained) setOpenItems(prev => (prev.includes('stream') ? prev : [...prev, 'stream']))
  }, [streamBlockingKey])
  return (
    <Accordion type="multiple" value={openItems} onValueChange={setOpenItems} className="!mt-0 mb-4 flex w-full flex-col gap-y-3">
      {children}
    </Accordion>
  )
}

interface OutboundSockoptAccordionProps {
  ob: Outbound
  patchOutbound: (next: Outbound) => void
  t: (key: string, opts?: Record<string, unknown>) => string
  dialerProxyTagOptions: readonly string[]
}

export function OutboundSockoptAccordion({ ob, patchOutbound, t, dialerProxyTagOptions }: OutboundSockoptAccordionProps) {
  const sockoptValue = outboundSockoptValue(ob)
  const sockoptConfigured = pruneSockoptObject(sockoptValue) != null

  return (
    <AccordionItem value="sockopt" className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline">
      <AccordionTrigger>
        <div className="flex flex-wrap items-center gap-2">
          <SlidersHorizontal className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
          <span>{t('coreEditor.sockopt.section')}</span>
          {sockoptConfigured && <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px] font-medium">{t('enabled', { defaultValue: 'on' })}</span>}
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-2 pb-4">
        <XrayStreamSockoptFields variant="outbound" value={sockoptValue} onChange={next => patchOutboundSockopt(ob, patchOutbound, next)} t={t} dialerProxyTags={dialerProxyTagOptions} />
      </AccordionContent>
    </AccordionItem>
  )
}

interface OutboundFinalmaskAccordionProps {
  ob: Outbound
  patchOutbound: (next: Outbound) => void
  t: (key: string, opts?: Record<string, unknown>) => string
}

export function OutboundFinalmaskAccordion({ ob, patchOutbound, t }: OutboundFinalmaskAccordionProps) {
  const finalmaskValue = outboundFinalmaskValue(ob)
  const finalmaskEnabled = finalmaskValue !== undefined
  const finalmaskConfigured = finalmaskHasContent(finalmaskValue)

  return (
    <AccordionItem value="finalmask" className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline">
      <AccordionTrigger>
        <div className="flex flex-wrap items-center gap-2">
          <SlidersHorizontal className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
          <span>{t('hostsDialog.finalmask.title', { defaultValue: 'FinalMask Settings' })}</span>
          {finalmaskConfigured && <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px] font-medium">{t('enabled', { defaultValue: 'on' })}</span>}
        </div>
      </AccordionTrigger>
      <AccordionContent className="space-y-4 px-2 pb-4">
        <div className="flex items-center justify-between gap-3 rounded-md border p-3">
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-medium">{t('enabled', { defaultValue: 'Enabled' })}</p>
          </div>
          <Switch
            checked={finalmaskEnabled}
            onCheckedChange={checked => {
              patchOutboundFinalmask(ob, patchOutbound, checked ? { tcp: [], udp: [], quicParams: {} } : undefined)
            }}
          />
        </div>
        {finalmaskEnabled && <XrayStreamFinalmaskFields value={finalmaskValue} onChange={next => patchOutboundFinalmask(ob, patchOutbound, next)} t={t} />}
      </AccordionContent>
    </AccordionItem>
  )
}

interface OutboundAdvancedAccordionProps {
  ob: Outbound
  patchOutbound: (next: Outbound) => void
  t: (key: string, opts?: Record<string, unknown>) => string
}

function patchAdvancedField(ob: Outbound, patchOutbound: (next: Outbound) => void, field: 'mux' | 'proxySettings', patch: Record<string, unknown> | null) {
  const base = { ...(ob as Record<string, unknown>) }
  if (patch == null) delete base[field]
  else base[field] = patch
  patchOutbound(stripSparseOutboundEnvelope(base) as Outbound)
}

function muxEnabled(mux: Record<string, unknown> | null, checked: boolean) {
  if (checked) return { ...(mux ?? {}), enabled: true }
  return mux ? { ...mux, enabled: false } : null
}

function MuxAccordion({ ob, patchOutbound, t }: OutboundAdvancedAccordionProps) {
  if (!('mux' in ob)) return null
  const mux = (ob as { mux?: Record<string, unknown> }).mux ?? null
  const patchMux = (patch: Record<string, unknown> | null) => patchAdvancedField(ob, patchOutbound, 'mux', patch)
  return (
      <AccordionItem key="mux" value="mux" className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline">
        <AccordionTrigger>
          <div className="flex flex-wrap items-center gap-2">
            <RefreshCw className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
            <span>{t('coreEditor.outbound.muxSection', { defaultValue: 'Multiplexing (Mux)' })}</span>
            {mux?.enabled === true && <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px] font-medium">{t('enabled', { defaultValue: 'on' })}</span>}
          </div>
        </AccordionTrigger>
        <AccordionContent className="px-2 pb-4">
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between rounded-lg border px-3 py-2.5">
              <div>
                <p className="text-sm font-medium">{t('coreEditor.outbound.mux.enabled', { defaultValue: 'Enable Mux' })}</p>
                <p className="text-muted-foreground text-xs">{t('coreEditor.outbound.mux.enabledHint', { defaultValue: 'Multiplex multiple streams over one connection' })}</p>
              </div>
              <Switch checked={mux?.enabled === true} onCheckedChange={checked => patchMux(muxEnabled(mux, checked))} />
            </div>

            {mux?.enabled === true && (<>
              <Separator />
              <MuxFields mux={mux} patchMux={patchMux} t={t} />
              </>
            )}
          </div>
        </AccordionContent>
      </AccordionItem>
  )
}

function MuxFields({ mux, patchMux, t }: { mux: Record<string, unknown>; patchMux: (patch: Record<string, unknown>) => void; t: OutboundAdvancedAccordionProps['t'] }) {
  const UDP443_OPTIONS = [
    { value: '__default', label: 'Default' },
    { value: 'allow', label: 'Allow' },
    { value: 'reject', label: 'Block' },
    { value: 'skip', label: 'Skip' },
  ]
  return (
                <div className="grid gap-4 sm:grid-cols-2">
                  <FieldRow label={t('coreEditor.outbound.mux.concurrency', { defaultValue: 'Concurrency' })}>
                    <Input
                      key={String(mux.concurrency ?? '')}
                      type="number"
                      dir="ltr"
                      inputMode="numeric"
                      className="h-10"
                      placeholder="8"
                      defaultValue={mux.concurrency !== undefined ? String(mux.concurrency) : ''}
                      onBlur={e => {
                        const v = e.target.value.trim()
                        const n = Number(v)
                        patchMux({ ...mux, concurrency: v === '' ? undefined : Number.isFinite(n) ? n : undefined })
                      }}
                    />
                  </FieldRow>

                  <FieldRow label={t('coreEditor.outbound.mux.xudpConcurrency', { defaultValue: 'XUDP Concurrency' })}>
                    <Input
                      key={String(mux.xudpConcurrency ?? '')}
                      type="number"
                      dir="ltr"
                      inputMode="numeric"
                      className="h-10"
                      placeholder="8"
                      defaultValue={mux.xudpConcurrency !== undefined ? String(mux.xudpConcurrency) : ''}
                      onBlur={e => {
                        const v = e.target.value.trim()
                        const n = Number(v)
                        patchMux({ ...mux, xudpConcurrency: v === '' ? undefined : Number.isFinite(n) ? n : undefined })
                      }}
                    />
                  </FieldRow>

                  <FieldRow label={t('coreEditor.outbound.mux.xudpProxyUDP443', { defaultValue: 'UDP Port 443 Handling' })} wide>
                    <Select
                      dir="ltr"
                      value={typeof mux.xudpProxyUDP443 === 'string' ? mux.xudpProxyUDP443 : '__default'}
                      onValueChange={v => patchMux({ ...mux, xudpProxyUDP443: v === '__default' ? undefined : v })}
                    >
                      <SelectTrigger className="h-10 w-full min-w-0" dir="ltr">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent dir="ltr">
                        {UDP443_OPTIONS.map(o => (
                          <SelectItem key={o.value} value={o.value}>
                            {o.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FieldRow>
                </div>
  )
}

function ProxyAccordion({ ob, patchOutbound, t }: OutboundAdvancedAccordionProps) {
  if (!('proxySettings' in ob)) return null
  const proxySettings = (ob as { proxySettings?: Record<string, unknown> }).proxySettings ?? null
  const patchProxySettings = (patch: Record<string, unknown> | null) => patchAdvancedField(ob, patchOutbound, 'proxySettings', patch)
  return (
      <AccordionItem key="proxy" value="proxy" className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline">
        <AccordionTrigger>
          <div className="flex flex-wrap items-center gap-2">
            <Shield className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
            <span>{t('coreEditor.outbound.proxySection', { defaultValue: 'Chain Proxy' })}</span>
            {typeof proxySettings?.tag === 'string' && proxySettings.tag && <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px]">{proxySettings.tag}</span>}
          </div>
        </AccordionTrigger>
        <AccordionContent className="px-2 pb-4">
          <div className="flex flex-col gap-4">
            <FieldRow label={t('coreEditor.outbound.proxy.tag', { defaultValue: 'Route Through Outbound Tag' })}>
              <Input
                key={String(proxySettings?.tag ?? '')}
                dir="ltr"
                className="h-10 w-full min-w-0 text-xs"
                placeholder="other-outbound-tag"
                defaultValue={typeof proxySettings?.tag === 'string' ? proxySettings.tag : ''}
                onBlur={e => {
                  const v = e.target.value.trim()
                  patchProxySettings(v ? { ...(proxySettings ?? {}), tag: v } : null)
                }}
              />
            </FieldRow>

            <div className="flex items-center justify-between rounded-lg border px-3 py-2.5">
              <div>
                <p className="text-sm font-medium">{t('coreEditor.outbound.proxy.transportLayer', { defaultValue: 'Transport Layer Proxy' })}</p>
                <p className="text-muted-foreground text-xs">
                  {t('coreEditor.outbound.proxy.transportLayerHint', {
                    defaultValue: 'Also proxy the transport layer stream',
                  })}
                </p>
              </div>
              <Switch checked={proxySettings?.transportLayer === true} onCheckedChange={checked => patchProxySettings({ ...(proxySettings ?? {}), transportLayer: checked || undefined })} />
            </div>
          </div>
        </AccordionContent>
      </AccordionItem>
  )
}

export function OutboundAdvancedAccordion(props: OutboundAdvancedAccordionProps) {
  // Items must register on the same Radix Accordion root.
  return [<MuxAccordion key="mux" {...props} />, <ProxyAccordion key="proxy" {...props} />]
}
