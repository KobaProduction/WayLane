import { changedFields, editorSnapshot } from '@/features/subscriptions/access-draft'
import { buildDefaultApplications } from '@/features/subscriptions/components/default-applications-catalog'
import { SubscriptionApplicationsSection } from '@/features/subscriptions/components/subscription-applications-section'
import { SubscriptionBrowserDisplaySection } from '@/features/subscriptions/components/subscription-browser-display-section'
import { SubscriptionCustomVariablesSection } from '@/features/subscriptions/components/subscription-custom-variables-section'
import { SubscriptionGeneralSettingsSection } from '@/features/subscriptions/components/subscription-general-settings-section'
import { SubscriptionResponseHeadersSection } from '@/features/subscriptions/components/subscription-response-headers-section'
import { SubscriptionRulesSection } from '@/features/subscriptions/components/subscription-rules-section'
import { SubscriptionSettingsSkeleton } from '@/features/subscriptions/components/subscription-settings-skeleton'
import {
  subscriptionSchema,
  type SubscriptionFormData,
  type SubscriptionFormInput,
  type SubscriptionApplicationFormData,
  type SubscriptionRuleFormData,
  defaultSubscriptionRules,
  browserDisplayDefaults,
  normalizeCustomVariablesForPayload,
} from '@/features/subscriptions/components/subscription-settings-schema'
import { Button } from '@/components/ui/button'
import { Form } from '@/components/ui/form'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { type SubRule as ApiSubRule } from '@/service/api'
import { zodResolver } from '@hookform/resolvers/zod'
import { useCallback, useEffect, useState } from 'react'
import { FieldErrors, useFieldArray, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useBeforeUnload, useBlocker, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { $fetch } from '@/service/http'
import { accessQueryKey, getSubscriptionAccess, saveSubscriptionAccess, type SubscriptionAccessSnapshot } from '@/features/subscriptions/subscription-access-contract'
import { POLICY_LANGUAGES, type ResponseRule, type PolicyLanguage } from '@/features/subscriptions/response-policy-contract'
import { SubscriptionResponsePolicyRules } from '@/features/subscriptions/components/subscription-response-policy-rules'
import Simulator from '@/features/subscriptions/components/access-simulator'
import Presets, { AccessContext, Responses, selectClass, type Catalog } from './_dashboard.subscription-response-policies'
import HwidSettings, { useDeviceForm } from './_dashboard.settings.hwid'
import SubscriptionWebhooksPage from './_dashboard.subscription-devices'

export default function SubscriptionSettings({ section, canEdit }: { section: string; canEdit: boolean }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: accessQueryKey, queryFn: getSubscriptionAccess, refetchOnWindowFocus: false })
  const catalog = useQuery({ queryKey: [...accessQueryKey, 'presets'], queryFn: () => $fetch<Catalog>('/api/subscription-access/presets') })
  const [saved, save] = useState<SubscriptionAccessSnapshot>()
  const [draft, setDraft] = useState<SubscriptionAccessSnapshot>()
  const [conflict, setConflict] = useState<string[]>([])
  const [isSaving, setSaving] = useState(false)
  const [activeSection, setActiveSection] = useState('general')
  const [browserTab, setBrowserTab] = useState('browser')
  const hwid = useDeviceForm(saved)
  const form = useForm<SubscriptionFormInput, unknown, SubscriptionFormData>({
    resolver: zodResolver(subscriptionSchema),
    defaultValues: {
      url_prefix: '',
      update_interval: 24,
      support_url: '',
      profile_title: '',
      announce: '',
      announce_url: '',
      allow_browser_config: true,
      browser_display: { ...browserDisplayDefaults },
      disable_sub_template: false,
      randomize_order: false,
      custom_variables: [],
      response_headers: {},
      header_placement: 'header',
      rules: [],
      applications: [],
    },
  })

  const { fields: ruleFields, append: appendRule, remove: removeRule, move: moveRule, update: updateRule, replace: replaceRules } = useFieldArray({ control: form.control, name: 'rules' })

  const {
    fields: applicationFields,
    append: appendApplication,
    remove: removeApplication,
    move: moveApplication,
    update: updateApplication,
    replace: replaceApplications,
  } = useFieldArray({ control: form.control, name: 'applications' })

  const toFormValues = useCallback(
    (subscriptionData: SubscriptionAccessSnapshot['config']): SubscriptionFormInput => ({
      url_prefix: subscriptionData?.url_prefix || '',
      update_interval: subscriptionData?.update_interval || 24,
      support_url: subscriptionData?.support_url || '',
      profile_title: subscriptionData?.profile_title || '',
      announce: subscriptionData?.announce || '',
      announce_url: subscriptionData?.announce_url || '',
      allow_browser_config: subscriptionData?.allow_browser_config ?? true,
      browser_display: { ...browserDisplayDefaults, ...(subscriptionData?.browser_display || {}) },
      disable_sub_template: subscriptionData?.disable_sub_template ?? false,
      randomize_order: subscriptionData?.randomize_order ?? false,
      custom_variables: subscriptionData?.custom_variables || [],
      response_headers: Object.fromEntries(Object.entries(subscriptionData?.response_headers || {}).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)])),
      header_placement: subscriptionData?.header_placement ?? 'header',
      rules:
        subscriptionData?.rules?.map((rule: ApiSubRule) => ({
          ...rule,
          pattern: rule.pattern,
          target: rule.target,
          response_headers: Object.fromEntries(Object.entries(rule.response_headers || {}).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)])),
        })) || [],
      applications: subscriptionData?.applications || [],
    }),
    [],
  )

  const reset = useCallback(
    (value: SubscriptionAccessSnapshot) => {
      const migrated = editorSnapshot(value)
      save(migrated)
      setDraft(migrated)
      form.reset(toFormValues(migrated.config))
      setConflict([])
    },
    [form, toFormValues],
  )
  useEffect(() => {
    if (query.data && !saved) reset(query.data)
  }, [query.data, saved, reset])
  const deviceDirty = hwid.formState.isDirty
  const dirty = form.formState.isDirty || deviceDirty || JSON.stringify(saved) !== JSON.stringify(draft)
  const leave = t('subscriptionResponsePolicy.ui.leaveTitle')
  useBlocker(({ nextLocation }) => dirty && !/^\/subscriptions\/access(?:\/|$)/.test(nextLocation.pathname) && !window.confirm(leave))
  useBeforeUnload(
    useCallback(
      e => {
        if (dirty) {
          e.preventDefault()
          e.returnValue = ''
        }
      },
      [dirty],
    ),
  )
  const deviceValues = hwid.watch()
  const values = form.watch()
  const onSubmit = async (data: SubscriptionFormData) => {
    if (!draft || !saved || !canEdit || isSaving) return
    if (overlaps.length && !window.confirm(t('accessEditor.overlap') + ' ' + overlaps.map(o => o.pattern).join(', '))) return
    if (!(await hwid.trigger())) {
      navigate('/subscriptions/access/hwid')
      return
    }
    setSaving(true)
    try {
      const processedRules = (data.rules || []).map(rule => ({
        ...rule,
        pattern: rule.pattern.trim(),
        target: rule.target,
        response_headers: Object.fromEntries(
          Object.entries(rule.response_headers || {})
            .map(([key, value]) => [key.trim(), value.trim()] as const)
            .filter(([key, value]) => key && value),
        ),
      }))

      const processedResponseHeaders = Object.fromEntries(
        Object.entries(data.response_headers || {})
          .map(([key, value]) => [key.trim(), value.trim()] as const)
          .filter(([key, value]) => key && value),
      )

      const processedCustomVariables = normalizeCustomVariablesForPayload(data.custom_variables)
      const rawApps = (data.applications || [])
        .map(app => ({
          name: app.name?.trim() || '',
          icon_url: app.icon_url?.trim() || undefined,
          import_url: app.import_url?.trim() || undefined,
          description: app.description || {},
          recommended: app.recommended || false,
          show_when_hwid_enabled: app.show_when_hwid_enabled || false,
          platform: app.platform,
          download_links: (app.download_links || [])
            .map(link => ({
              name: link.name?.trim() || '',
              url: link.url?.trim() || '',
              language: link.language,
            }))
            .filter(link => link.name && link.url),
        }))
        .filter(app => app.name)

      const platformHasRecommended: Record<string, boolean> = {}
      const processedApplications = rawApps.map(app => {
        if (app.recommended) {
          const recommendationKey = `${app.platform}:${app.show_when_hwid_enabled ? 'hwid' : 'standard'}`
          if (platformHasRecommended[recommendationKey]) return { ...app, recommended: false }
          platformHasRecommended[recommendationKey] = true
        }
        return app
      })

      const filteredData = {
        subscription: {
          ...data,
          url_prefix: data.url_prefix?.trim() || undefined,
          support_url: data.support_url?.trim() || undefined,
          profile_title: data.profile_title?.trim() || undefined,
          announce: data.announce?.trim() || undefined,
          announce_url: data.announce_url?.trim() || undefined,
          custom_variables: processedCustomVariables,
          response_headers: processedResponseHeaders,
          rules: processedRules,
          applications: processedApplications,
        },
      }

      const result = await saveSubscriptionAccess({
        ...draft,
        hwid: deviceDirty ? deviceValues : draft.hwid,
        config: { ...draft.config, ...filteredData.subscription },
      })
      reset(result)
      hwid.reset(deviceValues)
      queryClient.setQueryData(accessQueryKey, result)
      toast.success(t('settings.subscriptions.saveSuccess'))
    } catch (error) {
      const failure = error as { status?: number; data?: { detail?: string | { msg: string; loc: string[] }[] } }
      if (failure.status === 409) {
        toast.error(t('subscriptionResponsePolicy.ui.errorConflict'))
        const current = await getSubscriptionAccess()
        const next = editorSnapshot(current)
        setConflict(changedFields({ ...saved.config, hwid: saved.hwid }, { ...next.config, hwid: next.hwid }))
        queryClient.setQueryData(accessQueryKey, current)
      } else {
        const detail = failure.data?.detail
        toast.error(Array.isArray(detail) ? detail.map(x => x.loc.join('.') + ' ' + x.msg).join(', ') : detail || t('settings.subscriptions.saveFailed'))
      }
    } finally {
      setSaving(false)
    }
  }

  const onInvalid = (errors: FieldErrors<SubscriptionFormInput>) => {
    const extractFirstMessage = (errObj: unknown): string | undefined => {
      if (!errObj) return undefined
      if (Array.isArray(errObj)) {
        for (const item of errObj) {
          const message = extractFirstMessage(item)
          if (message) return message
        }
      } else if (typeof errObj === 'object' && errObj !== null) {
        const record = errObj as Record<string, unknown>
        if (typeof record.message === 'string') return record.message
        for (const key of Object.keys(record)) {
          const message = extractFirstMessage(record[key])
          if (message) return message
        }
      }
      return undefined
    }

    const firstMessage = extractFirstMessage(errors)
    toast.error(firstMessage || t('validation.formHasErrors', { defaultValue: 'Please fix the form errors before submitting' }))
  }

  const handleCancel = () => {
    if (saved && window.confirm(t('subscriptionResponsePolicy.ui.discardTitle'))) {
      reset(query.data ?? saved)
      hwid.reset()
    }
  }

  const handleResetToDefault = () => {
    replaceRules(defaultSubscriptionRules)
  }

  const handleLoadOrResetApplications = () => {
    replaceApplications(buildDefaultApplications())
    toast.success(t('settings.subscriptions.applications.loadedDefaults', { defaultValue: 'Default applications loaded' }))
  }

  const ruleValues = form.watch('rules') || []
  const patterns = ruleValues.flatMap((rule, index) => [rule.pattern, ...(rule.patterns ?? [])].map(pattern => ({ pattern, index })))
  const overlaps = patterns.filter(({ pattern, index }, i) => patterns.slice(0, i).some(other => other.index !== index && (other.pattern === pattern || ['.*', '^.*', '^.*$'].includes(other.pattern))))
  const applicationValues = form.watch('applications') || []
  if (query.error || catalog.error) return <p role="alert">{t('settings.subscriptions.loadError')}</p>
  if (!draft || !catalog.data) return <SubscriptionSettingsSkeleton />
  const policy = draft.config.response_policy
  const update = (response_policy: typeof policy) => setDraft({ ...draft, config: { ...draft.config, response_policy } })
  const rules = (rules: ResponseRule[]) => update({ ...policy, rules })
  const common = (rows: ResponseRule[]) => update({ ...policy, common: Object.fromEntries(rows.map(row => [row.reason, row])) })
  const backup = () => {
    if (!query.data) return
    const url = URL.createObjectURL(new Blob([JSON.stringify(query.data, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'subscription-access.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const restore = async (file: File) => {
    try {
      const data: SubscriptionAccessSnapshot = JSON.parse(await file.text())
      if (!data.config.response_policy || !data.hwid || !saved) throw Error()
      const restored = editorSnapshot({ ...data, etag: saved.etag })
      const input = toFormValues(restored.config)
      subscriptionSchema.parse(input)
      await $fetch('/api/subscription-access/preview', { method: 'POST', body: { draft: restored.config, hwid: restored.hwid, reason: 'allowed' } })
      if (!window.confirm(t('accessEditor.restore'))) return
      form.reset(input, { keepDefaultValues: true })
      hwid.reset({ ...restored.hwid, fallback_limit: restored.hwid.fallback_limit ?? 0, min_limit: restored.hwid.min_limit ?? 0, max_limit: restored.hwid.max_limit ?? 0 }, { keepDefaultValues: true })
      setDraft(restored)
    } catch {
      toast.error(t('validation.formHasErrors'))
    }
  }
  const title = section === 'response-policies' ? 'presets' : section === 'webhooks' ? 'integrations' : section
  return (
    <AccessContext.Provider value={{ policy, update, catalog: catalog.data, clients: ruleValues }}>
      <div className="w-full min-w-0 space-y-4 px-4 pt-4 pb-6" data-testid="subscription-delivery-settings">
        <Form {...form}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">{t('accessEditor.' + title)}</p>
              <p className="text-muted-foreground text-xs" role="status">
                {dirty ? t('subscriptionAccess.ui.status.unsaved') : t('subscriptionAccess.ui.status.saved')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" disabled={!dirty || isSaving} onClick={handleCancel}>
                {t('cancel')}
              </Button>
              {canEdit && (
                <Button type="button" onClick={form.handleSubmit(onSubmit, onInvalid)} disabled={!dirty || isSaving}>
                  {isSaving ? t('saving') : t('accessEditor.save')}
                </Button>
              )}
            </div>
          </div>

          {conflict.length > 0 && (
            <p role="alert" className="text-destructive text-sm break-all">
              {t('subscriptionResponsePolicy.ui.errorConflict')} · {conflict.join(', ')}
            </p>
          )}
          <fieldset disabled={isSaving || (!canEdit && section !== 'simulator')} className="min-w-0 space-y-4">
            {section === 'general' && (
              <Tabs value={activeSection} onValueChange={setActiveSection} className="min-w-0">
                <TabsList className="h-auto w-full justify-start gap-1 overflow-x-auto">
                  {['general', 'headers', 'responses'].map(id => (
                    <TabsTrigger key={id} value={id}>
                      {id === 'responses' ? t('subscriptionAccess.responses') : t('subscriptionAccess.ui.tabs.' + id)}
                    </TabsTrigger>
                  ))}
                </TabsList>
                <TabsContent value="general" className="pt-4">
                  <SubscriptionGeneralSettingsSection form={form} />
                  <div className="mt-4 flex flex-wrap items-center gap-3 border-t pt-4 text-sm">
                    <Button type="button" variant="outline" onClick={backup}>
                      {t('accessEditor.backup')}
                    </Button>
                    <label>
                      {t('accessEditor.restore')}
                      <input
                        className="block max-w-full"
                        type="file"
                        accept=".json"
                        onChange={e => {
                          const file = e.target.files?.[0]
                          if (file) void restore(file)
                          e.target.value = ''
                        }}
                      />
                    </label>
                  </div>
                </TabsContent>
                <TabsContent value="headers" className="space-y-8 pt-4">
                  <SubscriptionCustomVariablesSection form={form} />
                  <SubscriptionResponseHeadersSection form={form} />
                </TabsContent>
                <TabsContent value="responses" className="space-y-4 pt-4">
                  <p className="text-sm">{t('accessEditor.happ')}</p>
                  <label className="block max-w-sm text-sm">
                    {t('accessEditor.language')}
                    <select className={selectClass} value={policy.default_language ?? 'en'} onChange={e => update({ ...policy, default_language: e.target.value as PolicyLanguage })}>
                      {POLICY_LANGUAGES.map(l => (
                        <option key={l}>{l}</option>
                      ))}
                    </select>
                  </label>
                  <Responses common rows={Object.values(policy.common ?? {})} onChange={common} />
                </TabsContent>
              </Tabs>
            )}
            {section === 'clients' && (
              <>
                <p className="text-muted-foreground text-sm">{t('accessEditor.happ')}</p>
                {overlaps.length > 0 && (
                  <p role="alert" className="text-destructive text-sm break-all">
                    {t('accessEditor.overlap')} · {overlaps.map(item => '#' + (item.index + 1) + ' ' + item.pattern).join(', ')}
                  </p>
                )}
                <SubscriptionRulesSection
                  ruleFields={ruleFields}
                  rules={ruleValues as SubscriptionRuleFormData[]}
                  onMove={moveRule}
                  onResetToDefault={handleResetToDefault}
                  onAddRule={rule => {
                    const index = ruleValues.findIndex(r => ['^.*', '.*', '^.*$'].includes(r.pattern))
                    if (index < 0) appendRule(rule)
                    else replaceRules([...ruleValues.slice(0, index), rule, ...ruleValues.slice(index)])
                  }}
                  onUpdateRule={updateRule}
                  onRemoveRule={removeRule}
                />
                {policy.rules.length > 0 && (
                  <details className="rounded-md border p-3">
                    <summary className="cursor-pointer text-sm">
                      {t('accessEditor.legacy')} ({policy.rules.length})
                    </summary>
                    <SubscriptionResponsePolicyRules
                      rules={policy.rules}
                      canEdit={canEdit}
                      onAdd={r => rules([...policy.rules, r])}
                      onUpdate={(i, r) => rules(policy.rules.map((v, j) => (j === i ? r : v)))}
                      onRemove={i => rules(policy.rules.filter((_, j) => j !== i))}
                      onMove={(i, j) => {
                        const copy = [...policy.rules]
                        copy.splice(j, 0, ...copy.splice(i, 1))
                        rules(copy)
                      }}
                      onEditMessages={() => navigate('/subscriptions/access/response-policies')}
                    />
                  </details>
                )}
              </>
            )}
            {section === 'response-policies' && <Presets />}
            {section === 'hwid' && <HwidSettings form={hwid} />}
            {section === 'webhooks' && (
              <>
                <SubscriptionWebhooksPage draft={draft} setDraft={change => setDraft(change(draft))} />
                <h3 className="text-sm font-medium">{t('accessEditor.webhook')}</h3>
                <Responses
                  common
                  rows={Object.values(policy.common ?? {})}
                  onChange={common}
                  reasons={['commercial_denied', 'payment_required', 'subscription_expired', 'webhook_timeout', 'service_unavailable']}
                />
              </>
            )}
            {section === 'simulator' && <Simulator draft={{ ...draft, hwid: deviceValues, config: { ...draft.config, ...values } as SubscriptionAccessSnapshot['config'] }} />}
            {section === 'browser' && (
              <Tabs value={browserTab} onValueChange={setBrowserTab}>
                <TabsList>
                  {['browser', 'applications'].map(id => (
                    <TabsTrigger key={id} value={id}>
                      {t('subscriptionAccess.ui.tabs.' + id)}
                    </TabsTrigger>
                  ))}
                </TabsList>
                <TabsContent value="browser" className="pt-4">
                  <SubscriptionBrowserDisplaySection form={form} />
                </TabsContent>
                <TabsContent value="applications" className="pt-4">
                  <SubscriptionApplicationsSection
                    applicationFields={applicationFields}
                    applications={applicationValues as SubscriptionApplicationFormData[]}
                    onMove={moveApplication}
                    onLoadOrReset={handleLoadOrResetApplications}
                    onAdd={appendApplication}
                    onUpdate={updateApplication}
                    onRemove={removeApplication}
                    isSaving={isSaving}
                  />
                </TabsContent>
              </Tabs>
            )}
          </fieldset>
        </Form>
      </div>
    </AccessContext.Provider>
  )
}
