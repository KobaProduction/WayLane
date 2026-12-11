import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslation } from 'react-i18next'

interface ResponseRuleHeadersEditorProps {
  headers: Record<string, string>
  disabled: boolean
  onChange: (headers: Record<string, string>) => void
}

export function ResponseRuleHeadersEditor({ headers, disabled, onChange }: ResponseRuleHeadersEditorProps) {
  const { t } = useTranslation()
  const translate = (key: string) => t(`subscriptionResponsePolicy.ui.${key}`)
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
    <div className="space-y-3 rounded-md border border-dashed p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h5 className="text-sm font-medium">{translate('headersTitle')}</h5>
          <p className="text-xs text-muted-foreground">{translate('headersHint')}</p>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={disabled || entries.length >= 16} onClick={addHeader}>
          {translate('addHeader')}
        </Button>
      </div>
      {entries.map(([key, value], index) => (
        <div key={index} className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-end">
          <label className="min-w-0 space-y-1 text-xs">
            <span>{translate('headerName')}</span>
            <Input className="min-w-0 font-mono text-xs" aria-label={`${translate('headerName')} ${index + 1}`} disabled={disabled}
              value={key} maxLength={64} onChange={event => renameHeader(key, event.target.value)} />
          </label>
          <label className="min-w-0 space-y-1 text-xs">
            <span>{translate('headerValue')}</span>
            <Input className="min-w-0 font-mono text-xs" aria-label={`${translate('headerValue')} ${index + 1}`} disabled={disabled}
              value={value} maxLength={256} onChange={event => onChange({ ...headers, [key]: event.target.value })} />
          </label>
          <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => removeHeader(key)}>
            {translate('removeHeader')}
          </Button>
        </div>
      ))}
    </div>
  )
}
