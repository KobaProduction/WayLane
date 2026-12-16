import { createContext, useContext, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { ResponseRuleHeadersEditor } from '@/features/subscriptions/components/response-rule-headers-editor'
import {
  POLICY_LANGUAGES,
  POLICY_REASONS,
  LANGUAGE_LABELS,
  type PolicyLanguage,
  type PolicyReason,
  type ResponsePolicy,
  type ResponseRule,
  type Translations,
  type Translation,
} from '@/features/subscriptions/response-policy-contract'
import type { SubscriptionRuleFormData } from '@/features/subscriptions/components/subscription-settings-schema'

export type Catalog = Record<string, Translations>
type Editor = { policy: ResponsePolicy; catalog: Catalog; update: (policy: ResponsePolicy) => void; clients: SubscriptionRuleFormData[] }
export const AccessContext = createContext<Editor | null>(null)
export function useAccessEditor() {
  const value = useContext(AccessContext)
  if (!value) throw new Error('Missing access editor')
  return value
}
export const selectClass = 'mt-1 h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm'
function useLabels() {
  const { t } = useTranslation()
  const { policy } = useAccessEditor()
  const reason = (id: string) => t('subscriptionResponsePolicy.ui.reason.' + id)
  const keys = [...new Set([...POLICY_REASONS, ...Object.keys(policy.presets ?? {})])]
  return { t, reason, keys, label: (id: string) => policy.presets?.[id]?.name || reason(id) }
}

function MessageFields({ preset, values, onChange, local = false }: { preset: string; values: Translations; onChange: (value: Translations) => void; local?: boolean }) {
  const { policy, catalog } = useAccessEditor()
  const { t, i18n } = useTranslation()
  const [lang, setLang] = useState<PolicyLanguage>(POLICY_LANGUAGES.find(l => i18n.language.startsWith(l)) ?? 'en')
  const item = policy.presets?.[preset]
  const system = catalog[item?.base || preset]?.[lang]
  const legacy = policy.notices[preset]?.[lang]
  const inherited = local ? item?.translations[lang] : undefined
  const current = values[lang] ?? {}
  const change = (field: keyof Translation, value: string) => {
    onChange({ ...values, [lang]: { ...current, [field]: !value ? undefined : field === 'lines' ? value.split('\n') : value } })
  }
  return (
    <div className="space-y-3 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          {POLICY_LANGUAGES.map(code => (
            <Button type="button" size="sm" key={code} aria-pressed={lang === code} variant={lang === code ? 'default' : 'outline'} onClick={() => setLang(code)}>
              {LANGUAGE_LABELS[code]}
              {Object.values(values[code] ?? {}).some(Boolean) ? ' •' : ''}
            </Button>
          ))}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            const next = { ...values }
            delete next[lang]
            onChange(next)
          }}
        >
          {t('accessEditor.reset')}
        </Button>
      </div>
      {(['title', 'text', 'lines'] as const).map(field => {
        const fallback = inherited?.[field] ?? (field === 'text' ? legacy?.title : legacy?.[field]) ?? system?.[field]
        const raw = current[field]
        const source = raw ? (local ? 'clients' : 'presets') : inherited?.[field] || legacy ? 'presets' : 'system'
        const props = { dir: lang === 'fa' ? 'rtl' : 'ltr', value: Array.isArray(raw) ? raw.join('\n') : (raw ?? ''), placeholder: Array.isArray(fallback) ? fallback.join('\n') : (fallback ?? '') }
        return (
          <label key={field} className="block space-y-1">
            <span>
              {field === 'text' ? 'sub-info-text' : t('subscriptionResponsePolicy.ui.' + (field === 'title' ? 'subject' : 'lines'))} ·{' '}
              <span className="text-muted-foreground">{t('accessEditor.' + source)}</span>
            </span>
            {field === 'lines' ? (
              <Textarea {...props} onChange={e => change(field, e.target.value)} />
            ) : (
              <Input {...props} maxLength={field === 'text' ? 200 : 256} onChange={e => change(field, e.target.value)} />
            )}
          </label>
        )
      })}
    </div>
  )
}

export function Responses({
  rows,
  onChange,
  happ = false,
  common = false,
  reasons = POLICY_REASONS,
}: {
  rows: ResponseRule[]
  onChange: (rows: ResponseRule[]) => void
  happ?: boolean
  common?: boolean
  reasons?: readonly PolicyReason[]
}) {
  const { policy } = useAccessEditor()
  const { t, keys, label, reason } = useLabels()
  return (
    <div className="min-w-0 divide-y rounded-md border text-sm">
      {reasons.map(key => {
        const own = rows.find(row => row.reason === key)
        const inherited = common ? undefined : policy.common?.[key]
        const effective = own ?? inherited
        const preset = effective?.preset || policy.defaults?.[key] || key
        const defaultCode = ({ invalid_link: 404, unsupported_client: 406, rate_limited: 429, service_unavailable: 503, webhook_timeout: 503 } as Record<string, number>)[key] ?? 403
        const code = happ || effective?.mode === 'notice_200' ? 200 : (effective?.status ?? defaultCode)
        const rest = rows.filter(r => r.reason !== key)
        const patch = (change: Partial<ResponseRule>) =>
          onChange([
            ...rest,
            {
              name: key,
              id: key,
              reason: key,
              ua_match: 'contains',
              ua_value: '',
              mode: 'http_error',
              ...effective,
              ...change,
              ...(happ ? { mode: 'notice_200' as const, status: null } : {}),
            },
          ])
        return (
          <details key={key} className="min-w-0 p-3">
            <summary className="cursor-pointer break-words">
              <span className="font-medium">{reason(key)}</span> · HTTP {code}{' '}
              <span className="text-muted-foreground">
                {' '}
                · {label(preset)} · {t('accessEditor.' + (own ? 'override' : inherited ? 'general' : 'system'))}
              </span>
            </summary>
            <div className="mt-3 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label>
                  HTTP
                  <select
                    className={selectClass}
                    value={code === 200 ? 'notice' : 'error'}
                    disabled={happ}
                    onChange={e => patch({ mode: e.target.value === 'notice' ? 'notice_200' : 'http_error', status: null })}
                  >
                    <option value="notice">{t('subscriptionResponsePolicy.ui.notice200')}</option>
                    <option value="error">{t('subscriptionResponsePolicy.ui.httpError')}</option>
                  </select>
                  {code !== 200 && (
                    <Input
                      type="number"
                      min={400}
                      max={599}
                      value={effective?.status ?? ''}
                      placeholder={String(defaultCode)}
                      onChange={e => patch({ status: e.target.value ? Number(e.target.value) : null })}
                    />
                  )}
                </label>
                <label>
                  {t('accessEditor.presets')}
                  <select className={selectClass} value={preset} onChange={e => patch({ preset: e.target.value })}>
                    {keys.map(id => (
                      <option key={id} value={id}>
                        {label(id)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <MessageFields local preset={preset} values={effective?.translations ?? {}} onChange={translations => patch({ translations })} />
              <ResponseRuleHeadersEditor headers={effective?.response_headers ?? {}} disabled={false} onChange={response_headers => patch({ response_headers })} />
              {own && (
                <Button type="button" variant="outline" onClick={() => onChange(rest)}>
                  {t('accessEditor.reset')}
                </Button>
              )}
            </div>
          </details>
        )
      })}
    </div>
  )
}

export default function Presets() {
  const { policy, update, clients } = useAccessEditor()
  const { keys, label, t, reason } = useLabels()
  const [selected, select] = useState<string>('device_limit')
  const key = keys.includes(selected) ? selected : 'device_limit'
  const item = policy.presets?.[key] ?? { name: label(key), base: key as PolicyReason, translations: {} }
  const save = (id: string, value: typeof item) => update({ ...policy, presets: { ...policy.presets, [id]: value } })
  const references = [
    ...POLICY_REASONS.filter(r => (policy.common?.[r]?.preset || policy.defaults?.[r] || r) === key).map(reason),
    ...clients.flatMap(c => (c.responses ?? []).filter(r => (r.preset || policy.defaults?.[r.reason] || r.reason) === key).map(r => (c.name || c.pattern) + ' · ' + reason(r.reason))),
    ...policy.rules.filter(r => (r.preset || policy.defaults?.[r.reason] || r.reason) === key).map(r => r.name),
  ]
  function copy(blank: boolean) {
    const id = crypto.randomUUID()
    save(id, { ...item, name: blank ? t('accessEditor.new') : item.name.slice(0, 74) + ' (2)', translations: blank ? {} : structuredClone(item.translations) })
    select(id)
  }
  return (
    <section className="grid min-w-0 gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-1">
        <Button type="button" variant="outline" onClick={() => copy(true)}>
          + {t('accessEditor.new')}
        </Button>
        {keys.map(id => (
          <Button type="button" className="h-auto justify-start text-start break-words whitespace-normal" variant={id === key ? 'secondary' : 'ghost'} key={id} onClick={() => select(id)}>
            {label(id)}
          </Button>
        ))}
      </div>
      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 text-sm">
            {t('subscriptionResponsePolicy.ui.name')}
            <Input maxLength={80} value={item.name} onChange={e => save(key, { ...item, name: e.target.value })} />
          </label>
          <Button type="button" variant="outline" onClick={() => copy(false)}>
            {t('accessEditor.copy')}
          </Button>
        </div>
        <label className="block text-sm">
          {t('accessEditor.system')}
          <select className={selectClass} value={item.base} disabled={POLICY_REASONS.some(r => r === key)} onChange={e => save(key, { ...item, base: e.target.value as PolicyReason })}>
            {POLICY_REASONS.map(r => (
              <option key={r} value={r}>
                {reason(r)}
              </option>
            ))}
          </select>
        </label>
        <MessageFields preset={key} values={item.translations} onChange={translations => save(key, { ...item, translations })} />
        <p className="text-muted-foreground text-sm break-all">
          {t('accessEditor.used')} · {references.join(', ') || '—'}
        </p>
      </div>
    </section>
  )
}
