
import { Label } from '@/shared/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Separator } from '@/shared/ui/separator'
import { MasqueSettingsFields } from './masque-settings-fields'
import { stripEmptyStreamSettingsFromRecord } from '../../lib/outbound-editor-json'
import { isPlainObject, type StreamFieldIssue } from '../../lib/stream-form-fields'
import { useCoreEditorStore } from '../../model/core-editor-store'
import type { Outbound } from '@waylane/xray-config-kit'
import type { TFunction } from 'i18next'
import { useMemo } from 'react'
import { readSettings, commitSettings, type PatchOutbound } from './outbound-special-setting-support'
import { OutboundFreedomSettings } from './outbound-freedom-settings'
import { OutboundDnsSettings } from './outbound-dns-settings'
import { OutboundWireGuardSettings } from './outbound-wireguard-settings'

type ReportInvalidInputs = (fields: readonly string[]) => void

const noop = () => {}
function OutboundLoopbackInboundTagSelect({ ob, patchOutbound, t }: { ob: Outbound; patchOutbound: PatchOutbound; t: TFunction }) {
  const profile = useCoreEditorStore(s => s.xrayProfile)
  const inboundTags = useMemo(() => {
    const list = profile?.inbounds ?? []
    const seen = new Set<string>()
    const out: string[] = []
    for (const ib of list as Array<{ tag?: string }>) {
      const tag = String(ib.tag ?? '').trim()
      if (!tag || seen.has(tag)) continue
      seen.add(tag)
      out.push(tag)
    }
    out.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    return out
  }, [profile])

  const s = readSettings(ob)
  const inboundTag = typeof s.inboundTag === 'string' ? s.inboundTag.trim() : ''
  const selectValue = inboundTag || '__none__'
  const orphan = Boolean(inboundTag && !inboundTags.includes(inboundTag))

  return (
    <div className="flex max-w-xl flex-col gap-2">
      <Label className="text-xs font-medium">{t('coreEditor.outbound.loopback.inboundTag', { defaultValue: 'Inbound tag' })}</Label>
      <Select
        dir="ltr"
        value={selectValue}
        onValueChange={v => {
          const cur = readSettings(ob)
          const next = { ...cur }
          if (v === '__none__') delete next.inboundTag
          else next.inboundTag = v
          commitSettings(ob, next, patchOutbound)
        }}
      >
        <SelectTrigger className="h-10 text-xs" dir="ltr">
          <SelectValue placeholder={t('coreEditor.outbound.loopback.pickInbound', { defaultValue: 'Choose an inbound tag…' })} />
        </SelectTrigger>
        <SelectContent dir="ltr">
          <SelectItem value="__none__">{t('coreEditor.outbound.loopback.none', { defaultValue: '— None —' })}</SelectItem>
          {orphan ? (
            <SelectItem value={inboundTag}>
              {t('coreEditor.outbound.loopback.orphanTag', {
                tag: inboundTag,
                defaultValue: '{{tag}} (not in current inbounds)',
              })}
            </SelectItem>
          ) : null}
          {inboundTags.map(tag => (
            <SelectItem key={tag} value={tag}>
              {tag}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-muted-foreground text-xs">
        {t('coreEditor.outbound.loopback.hint', {
          defaultValue: 'Traffic from this outbound is re-injected into routing using this inbound tag.',
        })}
      </p>
    </div>
  )
}

function OutboundBlackholeSettings({ ob, patchOutbound, t }: { ob: Outbound; patchOutbound: PatchOutbound; t: TFunction }) {
  const s = readSettings(ob)
  const resp = (s.response && typeof s.response === 'object' && !Array.isArray(s.response) ? s.response : {}) as Record<string, unknown>
  const responseType = resp.type === 'http' ? 'http' : 'none'

  return (
    <div className="flex flex-col gap-2">
      <Label className="text-xs font-medium">{t('coreEditor.outbound.blackhole.responseType', { defaultValue: 'Response' })}</Label>
      <Select
        dir="ltr"
        value={responseType}
        onValueChange={v => {
          const cur = readSettings(ob)
          const next = { ...cur }
          if (v === 'none') {
            delete next.response
          } else {
            next.response = { type: 'http' }
          }
          commitSettings(ob, next, patchOutbound)
        }}
      >
        <SelectTrigger className="h-10 max-w-md" dir="ltr">
          <SelectValue />
        </SelectTrigger>
        <SelectContent dir="ltr">
          <SelectItem value="none">{t('coreEditor.outbound.blackhole.responseNone', { defaultValue: 'Close immediately (none)' })}</SelectItem>
          <SelectItem value="http">{t('coreEditor.outbound.blackhole.responseHttp', { defaultValue: 'HTTP 403 then close' })}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}

/**
 * MASQUE client settings: the server (`settings`), the masque transport (`streamSettings.masqueSettings`) and the HTTP
 * version (`streamSettings.tlsSettings.alpn`). The stream accordion keeps the network, security and other TLS fields.
 * `issues` are the dialog's `streamFieldIssuesForOutbound(ob)`, so the kit check runs once per draft.
 */
function OutboundMasqueSettings({
  ob,
  patchOutbound,
  t,
  issues,
  onInvalidInputsChange,
}: {
  ob: Outbound
  patchOutbound: PatchOutbound
  t: TFunction
  issues: readonly StreamFieldIssue[]
  onInvalidInputsChange: ReportInvalidInputs
}) {
  const settings = readSettings(ob)
  const rawStream = (ob as { streamSettings?: unknown }).streamSettings
  const stream = isPlainObject(rawStream) ? rawStream : {}
  const masque = isPlainObject(stream.masqueSettings) ? stream.masqueSettings : {}
  const tls = isPlainObject(stream.tlsSettings) ? stream.tlsSettings : {}
  const patchStream = (next: Record<string, unknown>) => patchOutbound(stripEmptyStreamSettingsFromRecord({ ...(ob as Record<string, unknown>), streamSettings: next }) as Outbound)

  return (
    <MasqueSettingsFields
      side="client"
      settings={settings}
      onSettingsChange={next => commitSettings(ob, next, patchOutbound)}
      transport={masque}
      onTransportChange={next => patchStream({ ...stream, masqueSettings: next })}
      alpn={tls.alpn}
      onAlpnChange={alpn => patchStream({ ...stream, tlsSettings: { ...tls, alpn } })}
      issues={issues}
      onInvalidInputsChange={onInvalidInputsChange}
      t={t}
    />
  )
}

export function OutboundSpecialProtocolSettings({
  ob,
  patchOutbound,
  t,
  streamIssues,
  onInvalidInputsChange,
}: {
  ob: Outbound
  patchOutbound: PatchOutbound
  t: TFunction
  /** Kit issues the MASQUE box shows: `streamFieldIssuesForOutbound(ob)`, computed once by the dialog. */
  streamIssues: readonly StreamFieldIssue[]
  /** Inputs of the MASQUE box holding text that does not parse (`[]` once it unmounts). */
  onInvalidInputsChange?: ReportInvalidInputs
}) {
  if (ob.protocol === 'freedom') {
    return (
      <>
        <Separator className="my-1" />
        <OutboundFreedomSettings ob={ob} patchOutbound={patchOutbound} t={t} />
      </>
    )
  }
  if (ob.protocol === 'dns') {
    return (
      <>
        <Separator className="my-1" />
        <OutboundDnsSettings ob={ob} patchOutbound={patchOutbound} t={t} />
      </>
    )
  }
  if (ob.protocol === 'blackhole') {
    return (
      <>
        <Separator className="my-1" />
        <OutboundBlackholeSettings ob={ob} patchOutbound={patchOutbound} t={t} />
      </>
    )
  }
  if (ob.protocol === 'loopback') {
    return (
      <>
        <Separator className="my-1" />
        <OutboundLoopbackInboundTagSelect ob={ob} patchOutbound={patchOutbound} t={t} />
      </>
    )
  }
  if (ob.protocol === 'wireguard') {
    return (
      <>
        <Separator className="my-1" />
        <OutboundWireGuardSettings ob={ob} patchOutbound={patchOutbound} t={t} />
      </>
    )
  }
  if (ob.protocol === 'masque') {
    return (
      <>
        <Separator className="my-1" />
        <OutboundMasqueSettings ob={ob} patchOutbound={patchOutbound} t={t} issues={streamIssues} onInvalidInputsChange={onInvalidInputsChange ?? noop} />
      </>
    )
  }
  return null
}
