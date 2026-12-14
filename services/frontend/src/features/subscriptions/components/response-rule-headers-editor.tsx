import { SubscriptionInfoHint } from './subscription-info-hint'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

interface ResponseRuleHeadersEditorProps {
  headers: Record<string, string>
  disabled: boolean
  onChange: (headers: Record<string, string>) => void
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
        <div key={index} className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-end">
          <label className="min-w-0 space-y-1 text-xs">
            <span>{t('settings.subscriptions.rules.headerName')}</span>
            <Input
              className="min-w-0 font-mono text-xs"
              aria-label={`${t('settings.subscriptions.rules.headerName')} ${index + 1}`}
              disabled={disabled}
              value={key}
              maxLength={64}
              onChange={event => renameHeader(key, event.target.value)}
              dir="ltr"
            />
          </label>
          <label className="min-w-0 space-y-1 text-xs">
            <span>{t('settings.subscriptions.rules.headerValue')}</span>
            <Input
              className="min-w-0 font-mono text-xs"
              aria-label={`${t('settings.subscriptions.rules.headerValue')} ${index + 1}`}
              disabled={disabled}
              value={value}
              maxLength={256}
              onChange={event => onChange({ ...headers, [key]: event.target.value })}
              dir="ltr"
            />
          </label>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="text-destructive"
            disabled={disabled}
            aria-label={t('delete')}
            onClick={() => removeHeader(key)}
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      ))}
    </div>
  )
}
