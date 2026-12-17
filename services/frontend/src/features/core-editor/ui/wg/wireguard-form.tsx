import { AmneziaWGSettingsForm } from './amneziawg-settings-form'
import { WireGuardPresharedKeyInput } from '../shared/wireguard-psk-input'
import { Button } from '@/shared/ui/button'
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { PasswordInput } from '@/shared/ui/password-input'
import { Textarea } from '@/shared/ui/textarea'
import { useCoreEditorStore } from '../../model/core-editor-store'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { cn } from '@/shared/lib/utils'
import { generateWireGuardKeyPair } from '@waylane/core-kit/wireguard'
import type { WireGuardCoreDraft, WireGuardCoreFieldKey } from '@waylane/wireguard-config-kit'
import { getWireGuardCoreFormCapabilities, syncWireGuardCoreDraftPublicKey } from '@waylane/wireguard-config-kit'
import { RefreshCcw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useForm, type ControllerRenderProps, type UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

function updateDraft(draft: WireGuardCoreDraft, key: keyof WireGuardCoreDraft, value: unknown): WireGuardCoreDraft {
  if (key === 'privateKey') {
    return syncWireGuardCoreDraftPublicKey({ ...draft, privateKey: String(value) })
  }
  return { ...draft, [key]: value } as WireGuardCoreDraft
}

function draftToFormValues(draft: WireGuardCoreDraft, fieldOrder: readonly WireGuardCoreFieldKey[]): Record<string, string> {
  const o: Record<string, string> = {}
  for (const k of fieldOrder) {
    if (k === 'extra') continue
    const v = draft[k as keyof WireGuardCoreDraft]
    o[k] = Array.isArray(v) ? (v as string[]).join('\n') : String(v ?? '')
  }
  o.mtu = String(draft.extra.mtu ?? '')
  return o
}

function wireGuardFieldLabel(key: string, fallback: string, t: (key: string, o?: { defaultValue?: string }) => string): string {
  return t(`coreEditor.wg.fields.${key}`, { defaultValue: fallback })
}

const WIREGUARD_FIELD_ORDER = ['interfaceName', 'listenPort', 'privateKey', 'publicKey', 'preSharedKey', 'address'] as const satisfies readonly WireGuardCoreFieldKey[]

function orderedWireGuardFieldKeys(fieldOrder: readonly WireGuardCoreFieldKey[]): WireGuardCoreFieldKey[] {
  const available = new Set(fieldOrder)
  const preferred = WIREGUARD_FIELD_ORDER.filter(key => available.has(key))
  const rest = fieldOrder.filter(key => key !== 'extra' && !preferred.includes(key))
  return [...preferred, ...rest]
}

type WireGuardForm = UseFormReturn<Record<string, string>>
type WireGuardFormField = ControllerRenderProps<Record<string, string>, string>
type UpdateWireGuardDraft = ReturnType<typeof useCoreEditorStore.getState>['updateWgDraft']
type WireGuardTranslation = ReturnType<typeof useTranslation>['t']
type WireGuardCapabilities = ReturnType<typeof getWireGuardCoreFormCapabilities>

interface WireGuardFieldProps {
  fieldKey: WireGuardCoreFieldKey
  metadata: NonNullable<WireGuardCapabilities['fields'][WireGuardCoreFieldKey]>
  form: WireGuardForm
  onField: (key: keyof WireGuardCoreDraft, value: unknown) => void
  regenerateKeys: () => void
  stopAutoName: () => void
}

interface WireGuardControlProps extends WireGuardFieldProps {
  field: WireGuardFormField
}

function syncField({ field, fieldKey, onField }: WireGuardControlProps, value: string) {
  field.onChange(value)
  onField(fieldKey, value)
}

function RebuildButton({ onClick, title }: { onClick: () => void; title: string }) {
  return <Button type="button" size="icon" variant="ghost" className="h-9 w-9 shrink-0" onClick={onClick} title={title}>
    <RefreshCcw className="h-3 w-3" />
  </Button>
}

function WireGuardPrivateKey({ field, metadata, regenerateKeys, ...other }: WireGuardControlProps) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  return (
    <FormControl>
      <div dir="ltr" className={cn('flex items-center gap-2', dir === 'rtl' ? 'flex-row-reverse' : 'flex-row')}>
        <div className="min-w-0 flex-1">
          <PasswordInput placeholder={metadata.placeholder} className="text-xs" {...field}
            onChange={event => syncField({ field, metadata, regenerateKeys, ...other }, event.target.value)} />
        </div>
        <RebuildButton onClick={regenerateKeys} title={t('coreEditor.wg.regenerateKeys', { defaultValue: 'Regenerate keypair' })} />
      </div>
    </FormControl>
  )
}

function WireGuardTextInput(props: WireGuardControlProps) {
  const { field, fieldKey: key, metadata, stopAutoName } = props
  const { t } = useTranslation()
  if (key === 'publicKey') return <FormControl><Input disabled className="text-xs" dir="ltr" placeholder={metadata.placeholder} {...field} /></FormControl>
  if (key === 'preSharedKey') return (
    <FormControl>
      <WireGuardPresharedKeyInput {...field} value={field.value ?? ''}
        generateLabel={t('coreEditor.wg.generatePreSharedKey', { defaultValue: 'Generate pre-shared key' })}
        onChange={value => syncField(props, value)}
        onGenerated={() => toast.success(t('coreEditor.wg.preSharedKeyGenerated', { defaultValue: 'Pre-shared key generated' }))} />
    </FormControl>
  )
  if (key === 'privateKey') return <WireGuardPrivateKey {...props} />
  if (metadata.input === 'secret') {
    return <FormControl><PasswordInput placeholder={metadata.placeholder} className="text-xs" dir="ltr" {...field}
      onChange={event => syncField(props, event.target.value)} /></FormControl>
  }
  return <FormControl><Input type="text" placeholder={metadata.placeholder} className="text-xs" dir="ltr" {...field} onChange={event => {
    const value = event.target.value
    field.onChange(value)
    if (key === 'interfaceName') stopAutoName()
    props.onField(key, value)
  }} /></FormControl>
}

function WireGuardNumericControl(props: WireGuardControlProps) {
  const { field, fieldKey, metadata } = props
  const { t } = useTranslation()
  const dir = useDirDetection()
  const input = <Input type="text" inputMode="numeric" placeholder={metadata.placeholder} className="text-xs" {...field}
    onChange={event => syncField(props, event.target.value)} />
  if (fieldKey !== 'listenPort') return <FormControl>{input}</FormControl>
  return (
    <FormControl>
      <div dir="ltr" className={cn('flex items-center gap-2', dir === 'rtl' ? 'flex-row-reverse' : 'flex-row')}>
        <div className="min-w-0 flex-1">{input}</div>
        <RebuildButton onClick={() => syncField(props, String(Math.floor(Math.random() * (65535 - 10000 + 1)) + 10000))}
          title={t('coreEditor.inbound.randomPort', { defaultValue: 'Generate random port' })} />
      </div>
    </FormControl>
  )
}

function WireGuardAddressControl({ field, metadata, fieldKey, onField }: WireGuardControlProps) {
  return <FormControl><Textarea rows={4} className="text-xs" dir="ltr" placeholder={metadata.placeholder} {...field} onChange={event => {
    const value = event.target.value
    field.onChange(value)
    onField(fieldKey, value.split('\n').map(line => line.trim()).filter(Boolean))
  }} /></FormControl>
}

function WireGuardControl(props: WireGuardControlProps) {
  const { fieldKey, field, metadata } = props
  switch (metadata.input) {
    case 'readonly': return <FormControl><Input readOnly={fieldKey !== 'publicKey'} disabled={fieldKey === 'publicKey'} className="text-xs" dir="ltr" {...field} /></FormControl>
    case 'secret':
    case 'text': return <WireGuardTextInput {...props} />
    case 'number': return <WireGuardNumericControl {...props} />
    case 'string-array': return <WireGuardAddressControl {...props} />
    default: return null
  }
}

function WireGuardConfiguredField(props: WireGuardFieldProps) {
  const { t } = useTranslation()
  const { fieldKey, metadata, form } = props
  const label = wireGuardFieldLabel(fieldKey, metadata.label, t)
  const wide = metadata.input === 'string-array' || fieldKey === 'preSharedKey' || fieldKey === 'address'
  return <FormField control={form.control} name={fieldKey} render={({ field }) => (
    <FormItem className={wide ? 'sm:col-span-2' : undefined}>
      <FormLabel>{label}</FormLabel>
      <WireGuardControl {...props} field={field} />
      <FormMessage />
    </FormItem>
  )} />
}

function wireGuardMtuDraft(current: WireGuardCoreDraft, value: string): WireGuardCoreDraft {
  const extra = { ...current.extra }
  if (value === '') delete extra.mtu
  else extra.mtu = /^\d+$/.test(value) ? Number(value) : value
  return { ...current, extra }
}

function WireGuardMtuInput({ field, update }: { field: WireGuardFormField; update: UpdateWireGuardDraft }) {
  const { t } = useTranslation()
  return (
    <FormItem className="sm:col-span-2">
      <FormLabel>{t('coreEditor.wg.fields.mtu')}</FormLabel>
      <FormControl>
        <Input type="text" inputMode="numeric" dir="ltr" className="text-xs" placeholder={t('coreEditor.wg.mtuPlaceholder')}
          {...field} onChange={event => {
            const value = event.target.value
            field.onChange(value)
            update(current => wireGuardMtuDraft(current, value))
          }} />
      </FormControl>
      <FormDescription>{t('coreEditor.wg.mtuDescription')}</FormDescription>
      <FormMessage />
    </FormItem>
  )
}

function regenerateWireGuardKeys(form: WireGuardForm, update: UpdateWireGuardDraft, t: WireGuardTranslation) {
  try {
    const pair = generateWireGuardKeyPair()
    form.setValue('privateKey', pair.privateKey, { shouldDirty: true })
    form.setValue('publicKey', pair.publicKey, { shouldDirty: true })
    update(draft => syncWireGuardCoreDraftPublicKey({ ...draft, privateKey: pair.privateKey, publicKey: pair.publicKey }))
    toast.success(t('coreEditor.wg.keysRegenerated', { defaultValue: 'New keypair generated' }))
  } catch {
    toast.error(t('coreEditor.wg.keysFailed', { defaultValue: 'Could not generate keys' }))
  }
}

function useAutoWireGuardName(form: WireGuardForm, isNew: boolean, update: UpdateWireGuardDraft) {
  const [automatic, setAutomatic] = useState(true)
  const port = form.watch('listenPort')
  useEffect(() => {
    if (!isNew || !automatic || !port) return
    const name = `wg_${port}`.toUpperCase()
    form.setValue('interfaceName', name)
    update(draft => ({ ...draft, interfaceName: name }))
  }, [isNew, automatic, port, form, update])
  return () => setAutomatic(false)
}

export function WireGuardCoreForm({ className }: { className?: string }) {
  const { t } = useTranslation()
  const draft = useCoreEditorStore(state => state.wgDraft)
  const isNew = useCoreEditorStore(state => state.isNew)
  const updateWgDraft = useCoreEditorStore(state => state.updateWgDraft)
  const caps = useMemo(() => getWireGuardCoreFormCapabilities(), [])
  const values = useMemo(() => draft ? draftToFormValues(draft, caps.fieldOrder) : {}, [draft, caps.fieldOrder])
  const form = useForm<Record<string, string>>({ values })
  const fieldOrder = useMemo(() => orderedWireGuardFieldKeys(caps.fieldOrder), [caps.fieldOrder])
  const stopAutoName = useAutoWireGuardName(form, isNew, updateWgDraft)
  if (!draft) return null
  const onField = (key: keyof WireGuardCoreDraft, value: unknown) => updateWgDraft(draft => updateDraft(draft, key, value))
  const regenerateKeys = () => regenerateWireGuardKeys(form, updateWgDraft, t)
  return (
    <Form {...form}>
      <form className={cn(className)} onSubmit={event => event.preventDefault()}>
        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
          {fieldOrder.map(fieldKey => {
            const metadata = caps.fields[fieldKey]
            if (!metadata || !['readonly', 'text', 'secret', 'number', 'string-array'].includes(metadata.input)) return null
            return <WireGuardConfiguredField key={fieldKey} fieldKey={fieldKey} metadata={metadata} form={form}
              onField={onField} regenerateKeys={regenerateKeys} stopAutoName={stopAutoName} />
          })}
          <AmneziaWGSettingsForm draft={draft} updateDraft={updateWgDraft} />
          <FormField control={form.control} name="mtu" render={({ field }) => <WireGuardMtuInput field={field} update={updateWgDraft} />} />
        </div>
      </form>
    </Form>
  )
}
