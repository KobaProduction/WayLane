import { type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Textarea } from '@/shared/ui/textarea'
import { CoreEditorSelect, coreEditorOptions } from '../shared/core-editor-select'
import { minimumEndpointPort, type ChangeField, type EndpointDraft, type Transport } from '../../model/blaze/endpoint-draft'

type Field = (field: keyof EndpointDraft, label: string, secret?: boolean) => ReactNode
type EndpointFieldsProps = { mode: Transport; draft: EndpointDraft; field: Field; change: ChangeField; invalid: boolean; pending: boolean; includeAddress?: boolean; children?: ReactNode; reality?: boolean }

function EndpointTransportFields({ mode, draft, field, change, invalid, pending, includeAddress, children, reality }: EndpointFieldsProps) {
  const { t } = useTranslation()
  const { create, tls, shadow, quic, outbound, webPath, ciphers, udp } = mode
  return <>
      {includeAddress && <>
      {field('address', t('coreEditor.blaze.endpointAddress'))}
      {invalid && <span role="alert" className="text-destructive">{minimumEndpointPort(outbound)}–65535</span>}
      </>}
      {children}
      {(tls || shadow || quic || reality) && outbound && field('sni', 'SNI')}
      {shadow && field('wrapper_password', 'ShadowTLS · ' + t('coreEditor.presentation.password'), true)}
      {webPath && field('path', t('coreEditor.blaze.transportPath'))}
      {!!ciphers.length && <CoreEditorSelect label={t('coreEditor.blaze.cipherLabel')} value={draft.cipher} disabled={pending}
        options={[{ value: '', label: create ? 'aes-128-gcm' : t('coreEditor.presentation.keep') },
          ...coreEditorOptions(ciphers.filter(value => !create || value !== 'aes-128-gcm'))]}
        onValueChange={value => change('cipher', value)} />}
      {udp && !reality && <CoreEditorSelect label="UDP" value={draft.udp} disabled={pending}
        options={[{ value: '', label: create ? t('coreEditor.blaze.dnsDefault') : t('coreEditor.presentation.keep') },
          { value: 'on', label: t('coreEditor.blaze.nativeRuleAllow') }, { value: 'off', label: t('coreEditor.blaze.nativeRuleBlock') }]}
        onValueChange={value => change('udp', value)} />}
  </>
}

function EndpointCredentialFields({ mode, draft, field, change }: EndpointFieldsProps) {
  const { t } = useTranslation()
  const { id, user, named, password, pair } = mode
  return <>
      {id && <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">{field('uuid', 'UUID', true)}</div>
        <Button type="button" variant="outline" onClick={() => change('uuid', crypto.randomUUID())}>
          {t('coreEditor.blaze.realityGenerate')}
        </Button>
      </div>}
      {(user || named) && field('username', t('coreEditor.blaze.endpointUser'))}
      {password && field('password', t('coreEditor.presentation.password'), true)}
      {pair && (['certificate', 'private_key'] as const).map(field => <label key={field} className="block">
        {t('coreEditor.presentation.' + field)} · PEM
        <Textarea className="min-h-20 font-mono text-xs"
          dir="ltr" autoComplete="off" spellCheck={false} value={draft[field]}
          onChange={event => change(field, event.target.value)} />
      </label>)}
  </>
}

export function EndpointFields(props: Omit<EndpointFieldsProps, 'field'> & { initial: EndpointDraft }) {
  const { t } = useTranslation()
  const { mode, draft, change, invalid, initial } = props
  const field: Field = (key, label, secret = false) => (
    <label className="block space-y-1"><span>{label}</span>
      <Input dir="ltr" autoComplete={secret ? 'new-password' : 'off'} type={secret ? 'password' : 'text'}
        disabled={key === 'name' && !mode.create} value={draft[key]} aria-invalid={key === 'address' && invalid}
        placeholder={!mode.create && !initial[key] ? t('coreEditor.presentation.keep') : ''}
        onChange={event => change(key, event.target.value)} />
    </label>
  )
  const fields = { ...props, field }
  return <>
    <EndpointTransportFields {...fields} />
    <EndpointCredentialFields {...fields} />
  </>
}
