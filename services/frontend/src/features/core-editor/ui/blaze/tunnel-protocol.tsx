import { useTranslation } from 'react-i18next'
import { Input } from '@/shared/ui/input'
import { CoreEditorSelect } from '../shared/core-editor-select'
import type { NativeEgressProtocol } from './native-egress-fields'
import { NATIVE_AWG_NUMBER_FIELDS, type NativeWgDraft } from './native-wireguard-fields'

type TunnelVariant = NativeEgressProtocol | 'amnezia'
type Obfuscation = NativeWgDraft['amnezia']

export function TunnelProtocolSelect({ protocol = 'wireguard', awg, supported = ['wireguard'], disabled, onChange }: {
  protocol?: NativeEgressProtocol
  awg: boolean
  supported?: NativeEgressProtocol[]
  disabled: boolean
  onChange: (awg: boolean, protocol: NativeEgressProtocol) => void
}) {
  const { t } = useTranslation()
  const options: { value: TunnelVariant; label: string }[] = []
  if (supported.includes('wireguard')) {
    options.push({ value: 'wireguard', label: 'WireGuard' }, { value: 'amnezia', label: 'AmneziaWG 3.1' })
  }
  if (supported.includes('reality')) options.push({ value: 'reality', label: 'VLESS · REALITY' })
  if (options.length === 1) return <span className="text-sm">{options[0].label}</span>
  return <CoreEditorSelect label={t('coreEditor.blaze.routeProtocol')} disabled={disabled}
    options={options} value={protocol === 'wireguard' && awg ? 'amnezia' : protocol}
    onValueChange={value => onChange(value === 'amnezia', value === 'reality' ? 'reality' : 'wireguard')} />
}

export function AmneziaFields({ values, disabled, onChange }: {
  values: Obfuscation
  disabled: boolean
  onChange: (values: Obfuscation) => void
}) {
  const { t } = useTranslation()
  return <fieldset disabled={disabled} className="min-w-0 space-y-2 rounded-md border p-3 sm:col-span-2">
    <legend className="px-1 text-sm font-medium">{t('coreEditor.blaze.egressAmneziaMode')}</legend>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {NATIVE_AWG_NUMBER_FIELDS.map(field => <label key={field} className="block space-y-1.5 text-sm">
        <span>{field.toUpperCase()}</span>
        <Input dir="ltr" inputMode="numeric" value={values[field]}
          onChange={event => onChange({ ...values, [field]: event.target.value })} />
      </label>)}
    </div>
    <p className="text-xs text-muted-foreground">{t('coreEditor.blaze.wgAmneziaHint')}</p>
  </fieldset>
}
