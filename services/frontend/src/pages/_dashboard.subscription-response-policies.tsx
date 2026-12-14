import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useBeforeUnload, useBlocker, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'
import { $fetch } from '@/service/http'
import { useQueryClient } from '@tanstack/react-query'
import { accessQueryKey, getSubscriptionAccess, saveSubscriptionAccess } from '@/features/subscriptions/subscription-access-contract'
import type { SubscriptionAccessSnapshot } from '@/features/subscriptions/subscription-access-contract'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { SubscriptionResponsePolicyRules } from '@/features/subscriptions/components/subscription-response-policy-rules'
import { SubscriptionInfoHint } from '@/features/subscriptions/components/subscription-info-hint'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  LANGUAGE_LABELS, POLICY_LANGUAGES, POLICY_REASONS,
  getNotice, withNotice, responsePolicyErrors, previewIsExplicitlyInert, reconcileSavedResponsePolicyDraft,
} from '@/features/subscriptions/response-policy-contract'
import type {
  PolicyLanguage, PolicyReason, ResponsePolicy, ResponsePolicySnapshot,
  ResponseRule, ResponsePreview,
} from '@/features/subscriptions/response-policy-contract'

const endpoint = '/api/subscription-access'
const TABS = ['rules', 'messages', 'preview'] as const
const EMPTY: ResponsePolicy = { rules: [], notices: {} }
type Tab = typeof TABS[number]
const formats = ['auto', 'links_base64', 'links', 'clash', 'clash_meta', 'xray', 'wireguard', 'sing_box', 'outline'] as const

function failureKey(error: unknown): string {
  const e = error as { status?: number }
  if (e.status === 409) return 'errorConflict'
  if (e.status === 422) return 'errorValidation'
  return 'errorGeneral'
}

export default function SubscriptionResponsePoliciesPage() {
  const { admin } = useAdmin()
  const queryClient = useQueryClient()
  const { t, i18n } = useTranslation()
  const tc = (key: string) => t(`subscriptionResponsePolicy.ui.${key}`)
  const describeReason = (value: string) => tc(`reason.${value}`)
  const canRead = hasPermission(admin, 'settings', 'read')
  const canUpdate = hasPermission(admin, 'settings', 'update')
  const [params, setParams] = useSearchParams()
  const tab = TABS.includes(params.get('tab') as Tab) ? params.get('tab') as Tab : 'rules'
  const urlLanguage = POLICY_LANGUAGES.includes(params.get('lang') as PolicyLanguage) ? params.get('lang') as PolicyLanguage : 'en'
  const [language, setLanguage] = useState<PolicyLanguage>(urlLanguage)
  const editingLanguageRef = useRef<PolicyLanguage>(urlLanguage)
  useEffect(() => {
    if (editingLanguageRef.current !== urlLanguage) {
      editingLanguageRef.current = urlLanguage
      setLanguage(urlLanguage)
    }
  }, [urlLanguage])
  const [saved, setSaved] = useState<ResponsePolicySnapshot | null>(null)
  const [accessSaved, setAccessSaved] = useState<SubscriptionAccessSnapshot | null>(null)
  const [draft, setDraft] = useState<ResponsePolicy>(EMPTY)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [editedReason, setEditedReason] = useState<PolicyReason>('device_limit')
  const [previewReason, setPreviewReason] = useState<PolicyReason>('device_limit')
  const [previewAgent, setPreviewAgent] = useState('Happ/2.0')
  const [previewAccept, setPreviewAccept] = useState('*/*')
  const [previewFormat, setPreviewFormat] = useState<(typeof formats)[number]>('auto')
  const [preview, setPreview] = useState<{ data: ResponsePreview; signature: string } | null>(null)
  const [previewPending, setPreviewPending] = useState(false)

  const canEdit = canUpdate && !loading && !saving
  const dirty = saved !== null && JSON.stringify(saved.config) !== JSON.stringify(draft)
  // Query-only changes are editor tabs; only leaving the workspace discards the draft.
  const navigationBlocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && currentLocation.pathname !== nextLocation.pathname,
  )
  useBeforeUnload(useCallback(event => {
    if (!dirty) return
    event.preventDefault()
    event.returnValue = ''
  }, [dirty]))
  const validation = useMemo(() => responsePolicyErrors(draft, (key, fallback) => t(
    `subscriptionResponsePolicy.ui.validation.${key}`, { defaultValue: fallback },
  )), [draft, t])
  const reasons = POLICY_REASONS
  const selectedNotice = getNotice(draft, editedReason, language)
  const previewSignature = JSON.stringify({ draft, previewAgent, previewAccept, previewFormat, previewReason, language })

  const fetchCurrent = useCallback(async () => {
    if (!canRead) return
    setLoading(true)
    try {
      const response = await getSubscriptionAccess()
      setAccessSaved(response)
      setDraft(response.config.response_policy)
      setSaved({ config: response.config.response_policy })
      setConflict(false)
      setError('')
      setPreview(null)
    } catch (reason) { setError(failureKey(reason)) }
    finally { setLoading(false) }
  }, [canRead])
  useEffect(() => { void fetchCurrent() }, [fetchCurrent])

  function navigate(nextTab: Tab, nextLanguage = language) {
    editingLanguageRef.current = nextLanguage
    setLanguage(nextLanguage)
    const query = new URLSearchParams(params)
    if (nextTab === 'rules') query.delete('tab')
    else query.set('tab', nextTab)
    if (nextLanguage === 'en') query.delete('lang')
    else query.set('lang', nextLanguage)
    setParams(query)
  }

  function updateRule(index: number, rule: ResponseRule) {
    setDraft(current => ({ ...current, rules: current.rules.map((item, i) => i === index ? rule : item) }))
    setPreview(null)
  }

  function addRule(rule: ResponseRule) {
    setDraft(current => ({ ...current, rules: [...current.rules, rule] }))
    setPreview(null)
  }

  function removeRule(index: number) {
    setDraft(current => ({ ...current, rules: current.rules.filter((_rule, i) => i !== index) }))
    setPreview(null)
  }

  function moveRule(from: number, to: number) {
    setDraft(current => {
      if (from < 0 || to < 0 || from >= current.rules.length || to >= current.rules.length) return current
      const rules = [...current.rules]
      const [moved] = rules.splice(from, 1)
      if (!moved) return current
      rules.splice(to, 0, moved)
      return { ...current, rules }
    })
    setPreview(null)
  }

  function changeNotice(field: 'title' | 'lines', value: string) {
    setDraft(current => {
      const lang = editingLanguageRef.current
      const previous = getNotice(current, editedReason, lang)
      const next = { ...previous, [field]: field === 'lines' ? value.split('\n') : value }
      return withNotice(current, editedReason, lang, next)
    })
    setPreview(null)
  }

  async function save() {
    if (!canUpdate || !saved || !accessSaved || !dirty || saving || conflict || validation.length) return
    setSaving(true)
    try {
      const result = await saveSubscriptionAccess({
        ...accessSaved,
        config: { ...accessSaved.config, response_policy: draft },
      })
      // A delayed save must not erase edits made after the request was sent.
      setDraft(current => reconcileSavedResponsePolicyDraft(current, draft, result.config.response_policy))
      setSaved({ config: result.config.response_policy })
      setAccessSaved(result)
      queryClient.setQueryData(accessQueryKey, result)
      setError('')
      setConflict(false)
      toast.success(tc('toastSaved'))
    } catch (reason) {
      const e = reason as { status?: number }
      setError(failureKey(reason))
      if (e.status === 409) setConflict(true)
    } finally { setSaving(false) }
  }

  async function runPreview() {
    if (validation.length || previewPending || !canRead) return
    setPreviewPending(true)
    const signature = previewSignature
    try {
      const result = await $fetch<ResponsePreview>(endpoint + '/preview', {
        method: 'POST', body: {
          config: draft, user_agent: previewAgent, accept: previewAccept,
          accept_language: language, client_format: previewFormat,
          reason: previewReason,
        },
      })
      setPreview({ data: result, signature })
    } catch (reason) { toast.error(tc(failureKey(reason))) }
    finally { setPreviewPending(false) }
  }

  if (!canRead) return <p className="p-4 text-sm text-muted-foreground" role="alert">{tc('noAccess')}</p>
  return <div className="min-w-0 space-y-4" data-testid="subscription-response-policies">
    <div className="space-y-4 px-4 pb-6">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <p className="font-semibold">{tc('behaviorTitle')}</p>
            <SubscriptionInfoHint content={tc('behaviorDesc')} />
          </div>
          <p className="text-xs text-muted-foreground" role="status">{loading && !saved ? tc('loading') : dirty ? tc('unsaved') : tc('saved')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" disabled={loading || saving} onClick={() => dirty ? setConfirmDiscard(true) : void fetchCurrent()}>{conflict ? tc('loadServer') : tc('refresh')}</Button>
          {canUpdate && <Button type="button" size="sm" disabled={!dirty || saving || loading || conflict || validation.length > 0} onClick={() => void save()}>{saving ? tc('saving') : tc('save')}</Button>}
        </div>
      </div>
      {error && <p role="alert" className="rounded-lg border border-destructive/50 p-3 text-sm text-destructive">{tc(error)} {conflict && tc('conflictDraft')}</p>}
      {validation.length > 0 && <div role="alert" className="rounded-lg border border-destructive/50 p-3 text-sm text-destructive"><p className="font-semibold">{tc('validationTitle')}</p><ul className="mt-2 list-disc space-y-1 pl-5">{validation.map((error, i) => <li key={i}>{error}</li>)}</ul></div>}
      {saved && <>
        <section className="flex items-center gap-2 rounded-lg border p-4">
          <h2 className="font-medium">{tc('policyTitle')}</h2>
          <SubscriptionInfoHint content={tc('policyDesc')} />
        </section>
        <Tabs value={tab} onValueChange={value => navigate(value as Tab)} className="space-y-4">
          <TabsList className="h-auto w-full flex-wrap justify-start gap-1" aria-label={tc('tabsLabel')}><TabsTrigger value="rules">{tc('rulesTab')}</TabsTrigger>
            <TabsTrigger value="messages">{tc('messagesTab')}</TabsTrigger>
            <TabsTrigger value="preview">{tc('previewTab')}</TabsTrigger>
          </TabsList>
          <TabsContent value="rules" className="pt-4">
            <SubscriptionResponsePolicyRules
              rules={draft.rules}
              canEdit={canEdit}
              onAdd={addRule}
              onUpdate={updateRule}
              onRemove={removeRule}
              onMove={moveRule}
              onEditMessages={reason => { setEditedReason(reason); navigate('messages') }}
            />
          </TabsContent>
          <TabsContent value="messages" className="space-y-4">
            <section className="space-y-3 rounded-lg border p-4">
              <div className="flex items-center gap-2"><h3 className="font-semibold">{tc('messagesTitle')}</h3><SubscriptionInfoHint content={tc('messagesDesc')} /></div>
              <div className="grid gap-3 sm:grid-cols-2"><label className="block space-y-1 text-sm"><span>{tc('reasonLabel')}</span><select aria-label={tc('noticeReason')} className="bg-background h-10 w-full rounded-md border px-3" value={reasons.includes(editedReason)?editedReason:'device_limit'} onChange={e=>setEditedReason(e.target.value as PolicyReason)}>{reasons.map(reason=><option key={reason} value={reason}>{describeReason(reason)}</option>)}</select></label><label className="block space-y-1 text-sm"><span>{tc('noticeLanguage')}</span><select aria-label={tc('noticeLanguage')} className="bg-background h-10 w-full rounded-md border px-3" value={language} onChange={e=>navigate(tab,e.target.value as PolicyLanguage)}>{POLICY_LANGUAGES.map(lang=><option key={lang} value={lang}>{LANGUAGE_LABELS[lang]}</option>)}</select></label></div>
              {draft.notices[editedReason]?.[language] ? <Badge variant="outline">{tc('noticePresent')}</Badge> : <Badge variant="outline">{tc('noticeMissing')}</Badge>}
              <label className="block space-y-1 text-sm"><span>{tc('subject')}</span><Input aria-label={tc('subject')} disabled={!canEdit} maxLength={256} value={selectedNotice.title} onChange={e=>changeNotice('title',e.target.value)} /></label>
              <label className="block space-y-1 text-sm"><span>{tc('lines')}</span><Textarea aria-label={tc('lines')} disabled={!canEdit} rows={6} value={selectedNotice.lines.join('\n')} onChange={e=>changeNotice('lines',e.target.value)} /></label>
              <div className="flex items-center gap-2"><SubscriptionInfoHint content={tc('noticeSecurity')} /></div>
              {canUpdate && <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant="outline" disabled={!canEdit} onClick={()=>setDraft(v=>withNotice(v,editedReason,language,{title:describeReason(editedReason),lines:[i18n.getFixedT(language)('subscriptionResponsePolicy.ui.defaultNotice')]}))}>{tc('safeFill')}</Button>{draft.notices[editedReason]?.[language] && <Button type="button" size="sm" variant="ghost" disabled={!canEdit} onClick={()=>setDraft(v=>{const notices={...v.notices};const translations={...(notices[editedReason]??{})};delete translations[language];if(Object.keys(translations).length)notices[editedReason]=translations;else delete notices[editedReason];return {...v,notices}})}>{tc('deleteTranslation')}</Button>}</div>}
            </section>
          </TabsContent>
          <TabsContent value="preview" className="space-y-4">
            <section className="space-y-3 rounded-lg border p-4"><div className="flex items-center gap-2"><h3 className="font-semibold">{tc('previewTitle')}</h3><SubscriptionInfoHint content={tc('previewDesc')} /></div>
              <div className="grid gap-3 sm:grid-cols-2"><label className="block space-y-1 text-sm"><span>User-Agent</span><Input aria-label={tc('previewUserAgent')} value={previewAgent} maxLength={512} onChange={e=>setPreviewAgent(e.target.value)} /></label><label className="block space-y-1 text-sm"><span>{tc('previewReason')}</span><select aria-label={tc('previewReason')} value={reasons.includes(previewReason)?previewReason:'device_limit'} className="bg-background h-10 w-full rounded-md border px-3" onChange={e=>setPreviewReason(e.target.value as PolicyReason)}>{reasons.map(reason=><option key={reason} value={reason}>{describeReason(reason)}</option>)}</select></label><label className="block space-y-1 text-sm"><span className="flex items-center gap-2">{tc('previewFormat')}<SubscriptionInfoHint content={tc('autoFormatHint')} /></span><select aria-label={tc('previewFormat')} className="bg-background h-10 w-full rounded-md border px-3" value={previewFormat} onChange={e=>setPreviewFormat(e.target.value as typeof previewFormat)}>{formats.map(value=><option key={value} value={value}>{tc(`format.${value}`)}</option>)}</select></label><label className="block space-y-1 text-sm"><span>HTTP Accept</span><Input aria-label={tc('previewAccept')} value={previewAccept} maxLength={512} onChange={e=>setPreviewAccept(e.target.value)} /></label></div>
              <Button disabled={previewPending || validation.length>0} onClick={()=>void runPreview()}>{previewPending ? tc('previewRunning') : tc('previewRun')}</Button>
              {preview && preview.signature !== previewSignature && <p role="status" className="text-sm text-muted-foreground">{tc('previewStale')}</p>}
              {preview && preview.signature === previewSignature && (
                <div role="status" className="space-y-2 rounded-lg border p-4" data-testid="response-policy-preview-result">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">HTTP {preview.data.status}</Badge>
                    <Badge variant="outline">
                      {preview.data.decision === 'notice_200' ? tc('previewNotice') :
                        preview.data.decision === 'normal_subscription' ? tc('previewNormal') : tc('previewDenied')}
                    </Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {tc('matchedRule')}: {draft.rules.find(rule => rule.id === preview.data.matched_rule_id)?.name ?? tc('noMatch')}
                    {' · '}{tc('previewLanguage')}: {LANGUAGE_LABELS[preview.data.language]}
                  </p>
                  {preview.data.format_source && (
                    <div className="space-y-1 text-sm text-muted-foreground">
                      <p>
                        {tc('effectiveFormat')}: {preview.data.effective_client_format
                          ? t(`subscriptionResponsePolicy.ui.format.${preview.data.effective_client_format}`, { defaultValue: preview.data.effective_client_format })
                          : tc('unmatchedFormat')}
                        {' · '}{tc(`formatSource.${preview.data.format_source}`)}
                      </p>
                      {preview.data.delivery_rule_pattern && (
                        <p className="break-all font-mono text-xs" dir="ltr">
                          {tc('deliveryRule')}: {preview.data.delivery_rule_pattern}
                        </p>
                      )}
                    </div>
                  )}
                  {previewIsExplicitlyInert(preview.data) && (
                    <div className="space-y-2">
                      <p className="font-medium">{preview.data.preview_title}</p>
                      {preview.data.preview_lines.map((line, index) => <p key={index} className="break-words text-sm">{line}</p>)}
                      <p className="text-xs text-muted-foreground">{tc('previewInert')}</p>
                    </div>
                  )}
                  {preview.data.decision === 'http_error' && preview.data.preview_title && (
                    <div className="space-y-2">
                      <p className="font-medium">{preview.data.preview_title}</p>
                      {preview.data.preview_lines.map((line, index) => <p key={index} className="break-words text-sm">{line}</p>)}
                    </div>
                  )}
                  {Object.keys(preview.data.response_headers ?? {}).length > 0 && (
                    <div className="space-y-1">
                      <p className="text-xs font-medium">{tc('previewHeaders')}</p>
                      <dl className="grid gap-1 text-xs">
                        {Object.entries(preview.data.response_headers ?? {}).map(([name, value]) => (
                          <div key={name} className="flex min-w-0 flex-wrap gap-2">
                            <dt className="font-mono font-semibold">{name}:</dt>
                            <dd className="break-all font-mono">{value}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  )}
                </div>
              )}
            </section>
          </TabsContent>
        </Tabs>
      </>}
    </div>
    <AlertDialog open={navigationBlocker.state === 'blocked'} onOpenChange={open => { if (!open && navigationBlocker.state === 'blocked') navigationBlocker.reset() }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{tc('leaveTitle')}</AlertDialogTitle><AlertDialogDescription>{tc('leaveDesc')}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel onClick={() => { if (navigationBlocker.state === 'blocked') navigationBlocker.reset() }}>{tc('keepEditing')}</AlertDialogCancel><AlertDialogAction onClick={() => { if (navigationBlocker.state === 'blocked') navigationBlocker.proceed() }}>{tc('leaveConfirm')}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{tc('discardTitle')}</AlertDialogTitle><AlertDialogDescription>{tc('discardDesc')}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{tc('keepEditing')}</AlertDialogCancel><AlertDialogAction onClick={()=>void fetchCurrent()}>{tc('loadServer')}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>
}
