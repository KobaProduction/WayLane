import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { $fetch } from '@/service/http'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { selectClass } from '@/pages/_dashboard.subscription-response-policies'
import { POLICY_REASONS, type ResponsePreview } from '../response-policy-contract'
import type { SubscriptionAccessSnapshot } from '../subscription-access-contract'

type Result = ResponsePreview & { body: string; preview_text: string; matches: number[]; internal_status: number; reason: string; preset: string; sources: Record<string, string> }
export default function Simulator({ draft }: { draft: SubscriptionAccessSnapshot }) {
  const { t } = useTranslation()
  const [params, set] = useState({
    user_agent: 'Happ/2.0',
    accept: '*/*',
    accept_language: 'ru',
    reason: 'allowed',
    device: 'known',
    device_limit: '',
    device_count: '0',
    roleLimit: '',
    roleMode: 'use_global',
    webhook: 'local',
  })
  const [output, show] = useState<{ signature: string; result: Result }>()
  const [error, fail] = useState(false)
  const [busy, wait] = useState(false)
  const { roleLimit, roleMode, ...inputs } = params
  const body = { draft: draft.config, hwid: draft.hwid, ...inputs, role: { mode: roleMode, fallback_limit: roleLimit || null }, device_limit: params.device_limit || null }
  const signature = JSON.stringify(body)
  const result = output?.signature === signature ? output.result : null
  async function run() {
    wait(true)
    fail(false)
    show(undefined)
    try {
      show({ signature, result: await $fetch<Result>('/api/subscription-access/preview', { method: 'POST', body }) })
    } catch {
      fail(true)
    } finally {
      wait(false)
    }
  }
  const options = {
    roleMode: ['use_global', 'override', 'disabled'],
    reason: ['allowed', ...POLICY_REASONS],
    device: ['known', 'missing', 'new'],
    webhook: ['local', 'allow', 'deny', 'timeout', 'unavailable'],
  }
  return (
    <section className="space-y-4 text-sm">
      <p className="text-muted-foreground">{t('subscriptionResponsePolicy.ui.previewDesc')}</p>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {(Object.keys(params) as Array<keyof typeof params>).map(key => {
          if (key === 'roleLimit' && roleMode !== 'override') return null
          const choices = options[key as keyof typeof options] as string[] | undefined
          const change = (value: string) => set({ ...params, [key]: value })
          return (
            <label className="min-w-0" key={key}>
              {t('accessEditor.' + key)}
              {choices ? (
                <select className={selectClass} value={params[key]} onChange={e => change(e.target.value)}>
                  {choices.map(v => (
                    <option key={v} value={v}>
                      {key === 'reason' && v !== 'allowed' ? t('subscriptionResponsePolicy.ui.reason.' + v) : t('accessEditor.' + (v === 'new' ? 'newDevice' : v))}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  className="mt-1"
                  type={key.startsWith('device_') || key === 'roleLimit' ? 'number' : 'text'}
                  min={0}
                  value={params[key]}
                  placeholder={key === 'device_limit' ? t('accessEditor.inherited') : ''}
                  onChange={e => change(e.target.value)}
                />
              )}
            </label>
          )
        })}
      </div>
      <Button type="button" disabled={busy} onClick={run}>
        {t('subscriptionResponsePolicy.ui.previewRun')}
      </Button>
      {error && <p role="alert">{t('validation.formHasErrors')}</p>}
      {output && !result && <p>{t('subscriptionResponsePolicy.ui.previewStale')}</p>}
      {result && (
        <div role="status" className="min-w-0 space-y-3 rounded-lg border p-4">
          <h3 className="font-semibold">
            HTTP {result.internal_status} → {result.status} · {result.reason ? t('subscriptionResponsePolicy.ui.reason.' + result.reason) : t('accessEditor.allowed')} ·{' '}
            {result.wire_format || result.effective_client_format}
          </h3>
          <p className="break-all">
            {t('accessEditor.clients')} · {result.matches.map(i => '#' + (i + 1) + ' ' + draft.config.rules[i].pattern).join(' → ') || '—'}
          </p>
          <p>
            {result.matched_rule_id} · {result.preset} · {result.language}
          </p>
          {result.preview_title && (
            <div dir="auto" className="bg-muted space-y-1 rounded-md p-3 break-words">
              <strong>{result.preview_title}</strong>
              <p>{result.preview_text}</p>
              {result.preview_lines.map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          )}
          <pre dir="ltr" className="max-h-80 overflow-auto text-xs break-all whitespace-pre-wrap">
            {JSON.stringify(result.sources, null, 2)}
            {'\n'}
            {JSON.stringify(result.response_headers, null, 2)}
            {'\n'}
            {result.body}
          </pre>
        </div>
      )}
    </section>
  )
}
