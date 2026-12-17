import { SubscriptionInfoHint } from './subscription-info-hint'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

interface ResponseRuleHeadersEditorProps {
  headers: Record<string, string>
  disabled: boolean
  onChange: (headers: Record<string, string>) => void
}

type HeaderRowProps = {
  name: string
  value: string
  index: number
  disabled: boolean
  onRename: (next: string) => void
  onValue: (next: string) => void
  onRemove: () => void
}

function ResponseHeaderRow({ name, value, index, disabled, onRename, onValue, onRemove }: HeaderRowProps) {
  const { t } = useTranslation()
  const nameLabel = t('settings.subscriptions.rules.headerName')
  const valueLabel = t('settings.subscriptions.rules.headerValue')
  return (
    <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-end">
      <label className="min-w-0 space-y-1 text-xs">
        <span>{nameLabel}</span>
        <Input className="min-w-0 font-mono text-xs" aria-label={nameLabel + ' ' + (index + 1)}
          disabled={disabled} value={name} maxLength={64} onChange={event => onRename(event.target.value)} dir="ltr" />
      </label>
      <label className="min-w-0 space-y-1 text-xs">
        <span>{valueLabel}</span>
        <Input className="min-w-0 font-mono text-xs" aria-label={valueLabel + ' ' + (index + 1)}
          disabled={disabled} value={value} maxLength={256} onChange={event => onValue(event.target.value)} dir="ltr" />
      </label>
      <Button type="button" size="icon" variant="ghost" className="text-destructive" disabled={disabled}
        aria-label={t('delete')} onClick={onRemove}><Trash2 className="size-4" /></Button>
    </div>
  )
}

export function ResponseRuleHeadersEditor({ headers, disabled, onChange }: ResponseRuleHeadersEditorProps) {
  const { t } = useTranslation()
  const entries = Object.entries(headers)

  function addHeader() {
    const nextName = Array.from({ length: 16 }, (_, index) => `X-Client-Notice-${index + 1}`)
      .find(name => !Object.keys(headers).some(existing => existing.toLowerCase() === name.toLowerCase()))
    if (nextName) onChange({ ...headers, [nextName]: '' })
  }

  function renameHeader(name: string, nextName: string) {
    if (nextName !== name && Object.keys(headers).some(existing => existing.toLowerCase() === nextName.toLowerCase())) return
    onChange(Object.fromEntries(entries.map(([key, value]) => [key === name ? nextName : key, value])))
  }

  function removeHeader(name: string) {
    onChange(Object.fromEntries(entries.filter(([key]) => key !== name)))
  }

  return (
    <div className="space-y-3 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h5 className="text-sm font-medium">{t('settings.subscriptions.rules.responseHeaders')}</h5>
          <SubscriptionInfoHint content={t('settings.subscriptions.rules.responseHeadersDescription')} />
        </div>
        <Button type="button" size="sm" variant="outline" disabled={disabled || entries.length >= 16} onClick={addHeader}>
          {t('settings.subscriptions.rules.addHeader')}
        </Button>
      </div>
      {entries.map(([key, value], index) => (
        <ResponseHeaderRow key={index} name={key} value={value} index={index} disabled={disabled}
          onRename={next => renameHeader(key, next)} onValue={next => onChange({ ...headers, [key]: next })}
          onRemove={() => removeHeader(key)} />
      ))}
    </div>
  )
}
