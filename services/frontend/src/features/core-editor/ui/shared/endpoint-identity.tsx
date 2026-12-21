import type { Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { Input } from '@/shared/ui/input'
import { CoreEditorSelect, type CoreEditorOption } from './core-editor-select'

export type ProtocolField<T extends string> = {
  value: T
  options: readonly CoreEditorOption<T>[]
  onValueChange: (value: T) => void
  error?: string
}

type NameField = {
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  maxLength?: number
  error?: string
  onBlur?: () => void
  ref?: Ref<HTMLInputElement>
}

export function EndpointIdentity<T extends string>({ name, protocol, disabled }: {
  name: NameField; protocol?: ProtocolField<T>; disabled?: boolean
}) {
  const { t } = useTranslation()
  return <div className={protocol ? 'grid gap-3 sm:col-span-2 sm:grid-cols-2' : 'sm:col-span-2'}>
    <label className="block min-w-0 space-y-1.5 text-sm font-medium">
      <span>{t('coreEditor.blaze.outboundName')}</span>
      <Input dir="ltr" autoComplete="off" disabled={disabled || name.disabled} maxLength={name.maxLength}
        ref={name.ref} value={name.value ?? ''} isError={!!name.error} aria-invalid={!!name.error}
        onBlur={name.onBlur} onChange={event => name.onChange(event.target.value)} />
      {name.error && <span role="alert" className="text-sm text-destructive">{name.error}</span>}
    </label>
    {protocol && <div className="min-w-0">
      <CoreEditorSelect label={t('coreEditor.field.protocol')} value={protocol.value} options={protocol.options}
        disabled={disabled} invalid={!!protocol.error} onValueChange={protocol.onValueChange} />
      {protocol.error && <p role="alert" className="text-sm text-destructive">{protocol.error}</p>}
    </div>}
  </div>
}
