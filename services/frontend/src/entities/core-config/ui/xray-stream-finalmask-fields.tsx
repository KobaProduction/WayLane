import type { UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import type { XrayNoiseSettings } from '@/shared/api/generated'
import { Input } from '@/shared/ui/input'
import { FormField, FormItem, FormLabel, FormControl } from '@/shared/ui/form'
import { CodeEditorPanel } from '@/shared/ui/code-editor-panel'
import { StringArrayPopoverInput } from '@/shared/ui/string-array-popover-input'
import { useEffect, useRef, useState } from 'react'

type Translate = ReturnType<typeof useTranslation>['t']

export function finalmaskArrayLabels(t: Translate) {
  return {
    addPlaceholder: t('arrayInput.addPlaceholder'),
    addButtonLabel: t('arrayInput.addButton'),
    itemsLabel: t('arrayInput.items'),
    emptyMessage: t('arrayInput.noItems'),
    duplicateErrorMessage: t('arrayInput.duplicateError'),
    clickToEditTitle: t('arrayInput.clickToEdit'),
    editItemTitle: t('arrayInput.editItem'),
    removeItemTitle: t('arrayInput.removeItem'),
    saveEditTitle: t('arrayInput.saveEdit'),
    cancelEditTitle: t('arrayInput.cancelEdit'),
  }
}

type FinalmaskFieldProps = {
  form: UseFormReturn<any>
  name: string
  label: string
  placeholder: string
  className?: string
}

type StringArrayFieldProps = FinalmaskFieldProps & { coerceToString?: boolean; t: Translate }

function normalizeStringArray(value: unknown, coerceToString?: boolean): string[] {
  if (!Array.isArray(value)) return []
  return coerceToString ? value.map(String) : value
}

export function FinalmaskStringArrayField({ form, name, label, placeholder, className, coerceToString, t }: StringArrayFieldProps) {
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem className={className}>
          <FormLabel className="text-xs">{label}</FormLabel>
          <FormControl>
            <StringArrayPopoverInput
              value={normalizeStringArray(field.value, coerceToString)}
              onChange={(next: string[]) => field.onChange(next)}
              placeholder={placeholder}
              {...finalmaskArrayLabels(t)}
            />
          </FormControl>
        </FormItem>
      )}
    />
  )
}

export function FinalmaskTextField({ form, name, label, placeholder, className, inputClassName = 'h-8 text-xs' }: FinalmaskFieldProps & { inputClassName?: string }) {
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem className={className}>
          <FormLabel className="text-xs">{label}</FormLabel>
          <FormControl>
            <Input placeholder={placeholder} {...field} value={field.value || ''} className={inputClassName} />
          </FormControl>
        </FormItem>
      )}
    />
  )
}

type NumberFieldProps = FinalmaskFieldProps & { min?: number; max?: number }

export function FinalmaskNumberField({ form, name, label, placeholder, min, max }: NumberFieldProps) {
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel className="text-xs">{label}</FormLabel>
          <FormControl>
            <Input type="number" min={min} max={max} placeholder={placeholder} {...field} value={field.value ?? ''}
              onChange={event => field.onChange(event.target.value === '' ? undefined : Number(event.target.value))} className="h-8 text-xs" />
          </FormControl>
        </FormItem>
      )}
    />
  )
}

interface JsonArrayFieldProps {
  form: UseFormReturn<any>
  name: string
  label: string
}

export function JsonArrayField({ form, name, label }: JsonArrayFieldProps) {
  return <FormField control={form.control} name={name} render={({ field }) => <JsonArrayEditor label={label} value={field.value} onChange={field.onChange} />} />
}

export function JsonObjectField({ form, name, label }: JsonArrayFieldProps) {
  return <FormField control={form.control} name={name} render={({ field }) => <JsonObjectEditor label={label} value={field.value} onChange={field.onChange} />} />
}

export function XdnsObjectArrayField({ form, name, label, hint }: JsonArrayFieldProps & { hint: string }) {
  const { t } = useTranslation()
  return <FormField control={form.control} name={name} render={({ field }) => <XdnsObjectArrayEditor label={label} hint={hint} value={field.value} onChange={field.onChange} invalidMessage={t('hostsDialog.finalmask.xdnsInvalidArray')} />} />
}

function XdnsObjectArrayEditor({ label, hint, value, onChange, invalidMessage }: { label: string; hint: string; value: unknown; onChange: (value: Record<string, unknown>[]) => void; invalidMessage: string }) {
  const serializedValue = JSON.stringify(Array.isArray(value) ? value : [], null, 2)
  const [editorText, setEditorText] = useState(serializedValue)
  const [error, setError] = useState(false)
  const lastEditedValue = useRef(serializedValue)

  useEffect(() => {
    if (serializedValue !== lastEditedValue.current) {
      lastEditedValue.current = serializedValue
      setEditorText(serializedValue)
      setError(false)
    }
  }, [serializedValue])

  return (
    <FormItem>
      <FormLabel className="text-xs">{label}</FormLabel>
      <p className="text-muted-foreground text-[11px]">{hint}</p>
      <FormControl>
        <CodeEditorPanel
          language="json"
          value={editorText}
          onChange={next => {
            setEditorText(next)
            try {
              const parsed: unknown = JSON.parse(next)
              if (Array.isArray(parsed) && parsed.every(item => item !== null && typeof item === 'object' && !Array.isArray(item))) {
                setError(false)
                lastEditedValue.current = JSON.stringify(parsed, null, 2)
                onChange(parsed as Record<string, unknown>[])
                return
              }
            } catch {
              // Keep the draft visible until it is valid JSON.
            }
            setError(true)
          }}
          embeddedContainerClassName="h-32"
        />
      </FormControl>
      {error && <p className="text-destructive text-[11px]">{invalidMessage}</p>}
    </FormItem>
  )
}

function JsonObjectEditor({ label, value, onChange }: { label: string; value: unknown; onChange: (value: Record<string, unknown> | undefined) => void }) {
  const { t } = useTranslation()
  const serializedValue = value && typeof value === 'object' && !Array.isArray(value) ? JSON.stringify(value, null, 2) : ''
  const [text, setText] = useState(serializedValue)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const next = value && typeof value === 'object' && !Array.isArray(value) ? JSON.stringify(value, null, 2) : ''
    setText(next)
    setError(null)
  }, [value])

  return (
    <div className="space-y-2">
      <FormLabel className="text-xs">{label}</FormLabel>
      <CodeEditorPanel
        language="json"
        value={text}
        onChange={next => {
          setText(next)
          const trimmed = next.trim()
          if (!trimmed) {
            setError(null)
            onChange(undefined)
            return
          }
          try {
            const parsed = JSON.parse(trimmed)
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              setError(t('hostsDialog.finalmask.mustBeJsonObject'))
              return
            }
            setError(null)
            onChange(parsed as Record<string, unknown>)
          } catch {
            setError(t('hostsDialog.finalmask.invalidJsonObject'))
          }
        }}
        embeddedContainerClassName="h-32"
      />
      {error && <p className="text-destructive text-[11px]">{error}</p>}
    </div>
  )
}

function JsonArrayEditor({ label, value, onChange }: { label: string; value: unknown; onChange: (value: XrayNoiseSettings[][]) => void }) {
  const serializedValue = JSON.stringify(Array.isArray(value) ? value : [], null, 2)
  const [text, setText] = useState(serializedValue)

  useEffect(() => {
    setText(serializedValue)
  }, [serializedValue])

  return (
    <FormItem>
      <FormLabel className="text-xs">{label}</FormLabel>
      <FormControl>
        <CodeEditorPanel
          value={text}
          language="json"
          onChange={val => {
            setText(val)
            try {
              const parsed = JSON.parse(val)
              if (Array.isArray(parsed)) {
                onChange(parsed as XrayNoiseSettings[][])
              }
            } catch {
              return
            }
          }}
          embeddedContainerClassName="h-32"
        />
      </FormControl>
    </FormItem>
  )
}
