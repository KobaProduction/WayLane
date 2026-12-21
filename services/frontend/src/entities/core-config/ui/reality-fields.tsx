import type { ReactNode } from 'react'
import { Button } from '@/shared/ui/button'
import { PasswordInput } from '@/shared/ui/password-input'
import { Input } from '@/shared/ui/input'
import { generateRealityKeyPair, generateRealityShortId } from '../model/xray-generation'

type FieldProps = {
  label: string
  inputLabel?: string
  generateLabel: string
  value: string
  disabled: boolean
  placeholder?: string
}

export function RealityPrivateKeyField({ label, inputLabel, generateLabel, value, disabled, placeholder,
  onChange, children }: FieldProps & {
  onChange: (privateKey: string, publicKey: string) => void
  children?: ReactNode
}) {
  function generate() {
    const pair = generateRealityKeyPair()
    onChange(pair.privateKey, pair.publicKey)
  }
  return <div className="min-w-0 space-y-2">
    <label className="block space-y-1.5 text-sm">
      <span>{label}</span>
      <PasswordInput autoComplete="new-password" dir="ltr" aria-label={inputLabel ?? label}
        value={value} disabled={disabled} placeholder={placeholder}
        onChange={event => onChange(event.target.value.trim(), '')} />
    </label>
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={generate}>{generateLabel}</Button>
      {children}
    </div>
  </div>
}

export function RealityShortIdField({ label, inputLabel, generateLabel, value, disabled, placeholder,
  multiple, onChange }: FieldProps & { multiple?: boolean; onChange: (value: string) => void }) {
  function generate() {
    const id = generateRealityShortId()
    onChange(multiple && value.trim() ? [value.trim(), id].join(', ') : id)
  }
  return <div className="min-w-0 space-y-1.5 text-sm">
    <span>{label}</span>
    <div className="flex min-w-0 gap-2">
      <Input dir="ltr" aria-label={inputLabel ?? label} value={value} maxLength={multiple ? undefined : 16}
        disabled={disabled} placeholder={placeholder}
        onChange={event => onChange(multiple ? event.target.value : event.target.value.trim().toLowerCase())} />
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={generate}>{generateLabel}</Button>
    </div>
  </div>
}
