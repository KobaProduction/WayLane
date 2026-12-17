import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { PasswordInput } from '@/shared/ui/password-input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { WireGuardPresharedKeyInput } from '../shared/wireguard-psk-input'
import { generateWireGuardKeyPair, getWireGuardPublicKey } from '@/entities/core-config'
import { NATIVE_AWG_NUMBER_FIELDS } from './native-wireguard-fields'
import type { NativeEgressProtocol } from './native-egress-fields'
import type { NativeEgressHopPatchDraft } from './native-egress-hop-patch'

type HopFieldProps = {
  protocol: NativeEgressProtocol
  value: NativeEgressHopPatchDraft
  mode: 'create' | 'patch'
  disabled: boolean
  index: number
  onChange: (changes: Partial<NativeEgressHopPatchDraft>) => void
}
type ProtocolFieldsProps = Omit<HopFieldProps, 'protocol'> & { tr: (key: string) => string }

function EgressAmneziaFields({ value, mode, disabled, index, onChange, tr }: ProtocolFieldsProps) {
  const replaceAwg = value.amneziaMode === 'replace'
  return <div className="space-y-3 border-t pt-3 sm:col-span-2">
        {mode === 'create' ? <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium">AmneziaWG 3.1</span>
          <Switch checked={replaceAwg} aria-label="AmneziaWG 3.1" disabled={disabled}
            onCheckedChange={checked => onChange({ amneziaMode: checked ? 'replace' : 'keep' })} />
        </div> : <label className="block space-y-2 text-sm"><span>{tr('egressAmneziaMode')}</span>
          <Select value={value.amneziaMode} disabled={disabled}
            onValueChange={selected => onChange({ amneziaMode: selected as NativeEgressHopPatchDraft['amneziaMode'] })}>
            <SelectTrigger aria-label={tr('egressAmneziaMode')}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="keep">{tr('egressAmneziaKeep')}</SelectItem>
              <SelectItem value="replace">{tr('egressAmneziaReplace')}</SelectItem>
              <SelectItem value="clear">{tr('egressAmneziaClear')}</SelectItem>
            </SelectContent>
          </Select>
        </label>}
        {replaceAwg && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {NATIVE_AWG_NUMBER_FIELDS.map(field => <label key={field} className="block space-y-1.5 text-sm">
            <span>{field.toUpperCase()}</span>
            <Input dir="ltr" inputMode="numeric" disabled={disabled}
              aria-label={`AmneziaWG ${field.toUpperCase()} ${index + 1}`} value={value.amnezia[field]}
              onChange={event => onChange({ amnezia: { ...value.amnezia, [field]: event.target.value } })} />
          </label>)}
        </div>}
      </div>
}

function EgressWireGuardFields(props: ProtocolFieldsProps) {
  const { value, mode, disabled, index, onChange, tr } = props
  const publicKey = getWireGuardPublicKey(value.privateKey)
  return <>
      <label className="block min-w-0 space-y-1.5 text-sm sm:col-span-2"><span>{tr('wgPrivateKey')}</span>
        <div className="flex min-w-0 gap-2">
          <PasswordInput dir="ltr" autoComplete="new-password" disabled={disabled}
            aria-label={`${tr('wgPrivateKey')} ${index + 1}`} className="min-w-0 flex-1"
            value={value.privateKey} onChange={event => onChange({ privateKey: event.target.value })} />
          <Button type="button" variant="outline" size="sm" disabled={disabled}
            onClick={() => onChange({ privateKey: generateWireGuardKeyPair().privateKey })}>{tr('wgGenerateKey')}</Button>
        </div>
      </label>
      {publicKey && <code className="break-all text-xs text-muted-foreground sm:col-span-2">
        {tr('wgPublicKey')}: {publicKey}
      </code>}
      <label className="block min-w-0 space-y-1.5 text-sm sm:col-span-2"><span>{tr('egressPeerPublicKey')}</span>
        <Input dir="ltr" aria-label={`${tr('egressPeerPublicKey')} ${index + 1}`} disabled={disabled}
          value={value.peerPublicKey} onChange={event => onChange({ peerPublicKey: event.target.value })} />
      </label>
      <label className="block min-w-0 space-y-1.5 text-sm sm:col-span-2"><span>{tr('wgPeerPresharedKey')}</span>
        <WireGuardPresharedKeyInput disabled={disabled || value.clearPreSharedKey}
          value={value.preSharedKey} aria-label={`${tr('wgPeerPresharedKey')} ${index + 1}`}
          generateLabel={tr('wgPeerGeneratePsk')}
          onChange={text => onChange({ preSharedKey: text, clearPreSharedKey: false })} />
      </label>
      {mode === 'patch' && <label className="flex items-center gap-2 text-sm sm:col-span-2">
        <Switch checked={value.clearPreSharedKey} disabled={disabled}
          aria-label={tr('wgPeerClearPsk')}
          onCheckedChange={checked => onChange({ clearPreSharedKey: checked, preSharedKey: checked ? '' : value.preSharedKey })} />
        {tr('wgPeerClearPsk')}
      </label>}
      <div className="grid min-w-0 gap-3 sm:col-span-2 sm:grid-cols-2">
        <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('egressTunnel')}</span>
          <Input dir="ltr" aria-label={`${tr('egressTunnel')} ${index + 1}`} disabled={disabled}
            placeholder="10.77.0.2/32" value={value.tunnelAddress}
            onChange={event => onChange({ tunnelAddress: event.target.value })} />
        </label>
        <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('egressAllowed')}</span>
          <Input dir="ltr" aria-label={`${tr('egressAllowed')} ${index + 1}`} disabled={disabled}
            placeholder="0.0.0.0/0" value={value.allowedIp}
            onChange={event => onChange({ allowedIp: event.target.value })} />
        </label>
        <label className="block min-w-0 space-y-1.5 text-sm"><span>MTU</span>
          <Input dir="ltr" aria-label={`MTU ${index + 1}`} disabled={disabled} inputMode="numeric"
            placeholder="1408" value={value.mtu} onChange={event => onChange({ mtu: event.target.value })} />
        </label>
        <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('egressKeepalive')}</span>
          <Input dir="ltr" aria-label={`${tr('egressKeepalive')} ${index + 1}`} disabled={disabled} inputMode="numeric"
            placeholder="25" value={value.keepalive} onChange={event => onChange({ keepalive: event.target.value })} />
        </label>
      </div>
      <EgressAmneziaFields {...props} />
  </>
}

function EgressRealityFields({ value, mode, disabled, index, onChange, tr }: ProtocolFieldsProps) {
  return <>
      <label className="block min-w-0 space-y-1.5 text-sm sm:col-span-2"><span>{tr('egressRealityPublicKey')}</span>
        <Input dir="ltr" aria-label={`${tr('egressRealityPublicKey')} ${index + 1}`} disabled={disabled}
          value={value.realityPublicKey} onChange={event => onChange({ realityPublicKey: event.target.value })} />
      </label>
      <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('realitySni')}</span>
        <Input dir="ltr" aria-label={`${tr('realitySni')} ${index + 1}`} disabled={disabled}
          value={value.realitySni} onChange={event => onChange({ realitySni: event.target.value })} />
      </label>
      <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('realityVlessUuid')}</span>
        <Input dir="ltr" aria-label={`${tr('realityVlessUuid')} ${index + 1}`} disabled={disabled}
          value={value.realityUserId} onChange={event => onChange({ realityUserId: event.target.value })} />
      </label>
      {mode === 'create' && <p className="text-xs text-muted-foreground sm:col-span-2">{tr('egressRealityHint')}</p>}
  </>
}

/** Shared schema-driven fields for create, insert and write-only patch modes. */
export function BlazeCoreEgressHopFields({ protocol, ...props }: HopFieldProps) {
  const { value, disabled, index, onChange } = props
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  return <div className="grid min-w-0 gap-3 sm:grid-cols-2">
    <label className="block min-w-0 space-y-1.5 text-sm sm:col-span-2"><span>{tr('egressEndpoint')}</span>
      <Input dir="ltr" aria-label={`${tr('egressEndpoint')} ${index + 1}`} disabled={disabled}
        placeholder={protocol === 'wireguard' ? 'vpn.example.org:51820' : 'edge.example.org:443'}
        value={value.endpoint} onChange={event => onChange({ endpoint: event.target.value })} />
    </label>
    {protocol === 'wireguard' ? <EgressWireGuardFields {...props} tr={tr} /> : <EgressRealityFields {...props} tr={tr} />}
  </div>
}
