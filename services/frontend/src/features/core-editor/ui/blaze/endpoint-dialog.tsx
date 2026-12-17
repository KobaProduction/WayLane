import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import type { BlazeEntryChange } from '../../lib/blaze-document-draft'

export const endpointLabels = {
  'tls-anytls': 'AnyTLS / TLS', 'tls-naiveproxy': 'NaiveProxy / TLS', snell: 'Snell',
  'ws-vless': 'VLESS / WebSocket', 'ws-vmess': 'VMess / WebSocket', 'ws-trojan': 'Trojan / WebSocket',
  'xhttp-vless': 'VLESS / XHTTP', 'shadowtls-vless': 'VLESS / ShadowTLS', 'shadowtls-trojan': 'Trojan / ShadowTLS',
  'tls-vless': 'VLESS / TLS', 'tls-vmess': 'VMess / TLS', 'tls-trojan': 'Trojan / TLS',
  tuic: 'TUIC', shadowsocks: 'Shadowsocks', http: 'HTTP', vmess: 'VMess', vless: 'VLESS',
  trojan: 'Trojan', socks: 'SOCKS5', hysteria2: 'Hysteria2',
}
export type EndpointSelection = { kind: keyof typeof endpointLabels; name?: string; address?: string }
type Direction = 'inbound' | 'outbound'
type EndpointProps = {
  direction: Direction
  item: EndpointSelection
  onStage: (change: BlazeEntryChange) => Promise<boolean>
  onClose: () => void
  onDirtyChange: (value: boolean) => void
}

const CIPHERS: Record<string, string[]> = {
  vmess: ['any', 'aes-128-gcm', 'chacha20-poly1305'],
  shadowsocks: ['aes-128-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305'],
}

function transportOptions(item: EndpointSelection, direction: Direction) {
  const create = item.name === undefined
  const outbound = direction === 'outbound'
  const tls = item.kind.startsWith('tls-')
  const base = item.kind.split('-').pop()!
  const shadow = item.kind.startsWith('shadowtls-')
  const webPath = item.kind.startsWith('ws-') || item.kind.startsWith('xhttp-')
  const named = base === 'naiveproxy' || (base === 'anytls' && !outbound)
  const udp = ['shadowsocks', 'snell', 'vmess', 'vless', 'socks', 'anytls'].includes(base)
  const ciphers = CIPHERS[base] ?? []
  const quic = base === 'tuic' || base === 'hysteria2'
  const pair = create && !outbound && (tls || quic)
  const id = ['tuic', 'vmess', 'vless'].includes(base)
  const user = ['http', 'socks'].includes(base)
  const password = !id || base === 'tuic'
  return { create, outbound, tls, shadow, webPath, named, udp, ciphers, quic, pair, id, user, password }
}

function initialEndpoint(item: EndpointSelection, outbound: boolean) {
  return {
    name: item.name ?? '', address: item.address ?? (outbound ? '' : '127.0.0.1:18443'),
    cipher: '', udp: '', path: '', wrapper_password: '', username: '', password: '', uuid: '', sni: '', certificate: '', private_key: '',
  }
}

type EndpointDraft = ReturnType<typeof initialEndpoint>
type Transport = ReturnType<typeof transportOptions>
type ChangeField = (field: keyof EndpointDraft, value: string) => void
type Field = (field: keyof EndpointDraft, label: string, secret?: boolean) => ReactNode

function minimumEndpointPort(outbound: boolean) {
  return outbound ? 1 : 1024
}

function invalidEndpointAddress(address: string, outbound: boolean) {
  if (!address) return false
  const port = Number(address.split(':').pop())
  return !address.includes(':') || !Number.isInteger(port) || port < minimumEndpointPort(outbound) || port > 65535
}

function validEndpointCredentials(draft: EndpointDraft, mode: Transport) {
  if (mode.named && !draft.username || mode.id && !draft.uuid) return false
  if (mode.password && !mode.user && !draft.password) return false
  return !mode.user || !!draft.username === !!draft.password
}

function validNewEndpoint(draft: EndpointDraft, mode: Transport) {
  if (!draft.address || mode.webPath && !draft.path.startsWith('/') || mode.shadow && !draft.wrapper_password) return false
  if (mode.tls && mode.outbound && !draft.sni) return false
  if (mode.pair && (!draft.certificate.trim() || !draft.private_key.trim())) return false
  return validEndpointCredentials(draft, mode)
}

function endpointChange(draft: EndpointDraft, props: EndpointProps, create: boolean): BlazeEntryChange {
  const { udp, ...rest } = draft
  const fields = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== ''))
  return {
    ...fields, ...(udp ? { udp_enabled: udp === 'on' } : {}),
    operation: 'endpoint_edit', direction: props.direction, create, name: draft.name.trim(), protocol: props.item.kind,
  }
}

function transportDescription(mode: Transport) {
  if (mode.quic) return 'QUIC'
  if (mode.shadow) return 'TCP · ShadowTLS'
  return mode.tls ? 'TCP · TLS' : 'TCP'
}

type EndpointFieldsProps = { mode: Transport; draft: EndpointDraft; field: Field; change: ChangeField; invalid: boolean }

function EndpointTransportFields({ mode, draft, field, change, invalid }: EndpointFieldsProps) {
  const { t } = useTranslation()
  const { create, tls, shadow, quic, outbound, webPath, ciphers, udp } = mode
  return <>
      {field('name', t('coreEditor.blaze.outboundName'))}
      {field('address', t('coreEditor.blaze.endpointAddress'))}
      {invalid && <span role="alert" className="text-destructive">{minimumEndpointPort(outbound)}–65535</span>}
      {(tls || shadow || quic) && outbound && field('sni', 'SNI')}
      {shadow && field('wrapper_password', 'ShadowTLS · ' + t('coreEditor.presentation.password'), true)}
      {webPath && field('path', t('coreEditor.blaze.transportPath'))}
      {!!ciphers.length && <label className="block">{t('coreEditor.blaze.cipherLabel')}
        <select className="block w-full rounded-md border bg-background p-2" value={draft.cipher}
          onChange={event => change('cipher', event.target.value)}>
          <option value="">{create ? 'aes-128-gcm' : t('coreEditor.presentation.keep')}</option>
          {ciphers.filter(value => !create || value !== 'aes-128-gcm').map(value => <option key={value}>{value}</option>)}
        </select></label>}
      {udp && <label className="block">UDP
        <select className="block w-full rounded-md border bg-background p-2" value={draft.udp}
          onChange={event => change('udp', event.target.value)}>
          <option value="">{create ? t('coreEditor.blaze.dnsDefault') : t('coreEditor.presentation.keep')}</option>
          <option value="on">{t('coreEditor.blaze.nativeRuleAllow')}</option>
          <option value="off">{t('coreEditor.blaze.nativeRuleBlock')}</option>
        </select></label>}
  </>
}

function EndpointCredentialFields({ mode, draft, field, change }: EndpointFieldsProps) {
  const { t } = useTranslation()
  const { id, user, named, password, pair } = mode
  return <>
      {id && field('uuid', 'UUID', true)}
      {(user || named) && field('username', t('coreEditor.blaze.endpointUser'))}
      {password && field('password', t('coreEditor.presentation.password'), true)}
      {pair && (['certificate', 'private_key'] as const).map(field => <label key={field} className="block">
        {t('coreEditor.presentation.' + field)} · PEM
        <textarea className="block min-h-20 w-full rounded-md border bg-background p-2 font-mono text-xs"
          dir="ltr" autoComplete="off" spellCheck={false} value={draft[field]}
          onChange={event => change(field, event.target.value)} />
      </label>)}
  </>
}

export function EndpointDialog(props: EndpointProps) {
  const { t } = useTranslation()
  const { item, onStage, onClose, onDirtyChange } = props
  const mode = transportOptions(item, props.direction)
  const [initial] = useState(() => initialEndpoint(item, mode.outbound))
  const [draft, setDraft] = useState(initial)
  const [pending, setPending] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])

  const invalid = invalidEndpointAddress(draft.address, mode.outbound)
  const ready = !pending && dirty && !invalid && !!draft.name.trim() && (!mode.create || validNewEndpoint(draft, mode))
  const change: ChangeField = (key, value) => setDraft(previous => ({ ...previous, [key]: value }))

  async function submit() {
    if (!ready) return
    setPending(true)
    try {
      if (await onStage(endpointChange(draft, props, mode.create))) onClose()
    } finally { setPending(false) }
  }

  const field: Field = (key, label, secret = false) => (
    <label className="block space-y-1"><span>{label}</span>
      <Input dir="ltr" autoComplete={secret ? 'new-password' : 'off'} type={secret ? 'password' : 'text'}
        disabled={key === 'name' && !mode.create} value={draft[key]} aria-invalid={key === 'address' && invalid}
        placeholder={!mode.create && !initial[key] ? t('coreEditor.presentation.keep') : ''}
        onChange={event => change(key, event.target.value)} />
    </label>
  )
  const fields = { mode, draft, field, change, invalid }
  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !pending) onClose() }}
    title={endpointLabels[item.kind]} description={transportDescription(mode)} showDescription
    initialData={initial} getCurrentData={() => draft} inlinePersistValidation={false} size="md"
    footerExtra={<Button type="button" disabled={!ready} onClick={() => void submit()}>{t('coreEditor.blaze.draftStage')}</Button>}>
    <fieldset disabled={pending} className="space-y-3 text-sm">
      <EndpointTransportFields {...fields} />
      <EndpointCredentialFields {...fields} />
    </fieldset>
  </CoreEditorFormDialog>
}
