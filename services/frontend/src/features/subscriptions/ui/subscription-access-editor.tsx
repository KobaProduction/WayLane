import { useState } from 'react'
import { HwidPolicyFields } from '@/entities/hwid-policy'
import { Button } from '@/shared/ui/button'
import { Form } from '@/shared/ui/form'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { downloadAccessBackup } from '../model/access-file'
import { POLICY_LANGUAGES, type PolicyLanguage, type ResponsePolicy, type ResponseRule } from '../model/response-policy-contract'
import { useAccessEditor, type AccessEditorModel } from '../model/use-access-editor'
import type { SubscriptionAccessSnapshot } from '../model/subscription-access-contract'
import type { SubscriptionApplicationFormData, SubscriptionRuleFormData } from '../model/subscription-settings-schema'
import Presets, { AccessContext, Responses, selectClass } from './access-response-presets'
import Simulator from './access-simulator'
import { SubscriptionApplicationsSection } from './subscription-applications-section'
import { SubscriptionBrowserDisplaySection } from './subscription-browser-display-section'
import { SubscriptionCustomVariablesSection } from './subscription-custom-variables-section'
import { SubscriptionGeneralSettingsSection } from './subscription-general-settings-section'
import { SubscriptionInfoHint } from './subscription-info-hint'
import { SubscriptionResponseHeadersSection } from './subscription-response-headers-section'
import { SubscriptionResponsePolicyRules } from './subscription-response-policy-rules'
import { SubscriptionRulesSection } from './subscription-rules-section'
import { SubscriptionSettingsSkeleton } from './subscription-settings-skeleton'
import { SubscriptionWebhooks } from './subscription-device-admission'

type ActiveAccessProps = { model: AccessEditorModel; section: string; canEdit: boolean }
type AccessSectionProps = Omit<ActiveAccessProps, 'section'>

function AccessHeader({ model, section, canEdit }: ActiveAccessProps) {
  const { t, dirty, isSaving, discard, form, submit, invalid } = model
  const titles: Record<string, string> = { 'response-policies': 'presets', webhooks: 'integrations' }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
      <div className="min-w-0">
        <p className="text-sm font-medium">{t('accessEditor.' + (titles[section] ?? section))}</p>
        <p className="text-muted-foreground text-xs" role="status">
          {dirty ? t('subscriptionAccess.ui.status.unsaved') : t('subscriptionAccess.ui.status.saved')}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" disabled={!dirty || isSaving} onClick={discard}>{t('cancel')}</Button>
        {canEdit && (
          <Button type="button" onClick={form.handleSubmit(submit, invalid)} disabled={!dirty || isSaving}>
            {isSaving ? t('saving') : t('accessEditor.save')}
          </Button>
        )}
      </div>
    </div>
  )
}

function AccessBackup({ model }: { model: AccessEditorModel }) {
  const { t, query, restore } = model
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3 border-t pt-4 text-sm">
      <Button type="button" variant="outline" onClick={() => downloadAccessBackup(query.data)}>{t('accessEditor.backup')}</Button>
      <label>
        {t('accessEditor.restore')}
        <input className="block max-w-full" type="file" accept=".json" onChange={event => {
          const file = event.target.files?.[0]
          if (file) void restore(file)
          event.target.value = ''
        }} />
      </label>
    </div>
  )
}

type PolicyData = {
  policy: ResponsePolicy
  update: (next: ResponsePolicy) => void
  common: (rows: ResponseRule[]) => void
}

function GeneralAccessTabs({ model, policy, update, common, active, onChange }: PolicyData & {
  model: AccessEditorModel; active: string; onChange: (tab: string) => void
}) {
  const { t, form } = model
  return (
    <Tabs value={active} onValueChange={onChange} className="min-w-0">
      <TabsList className="h-auto w-full justify-start gap-1 overflow-x-auto">
        {['general', 'headers', 'responses'].map(id => (
          <TabsTrigger key={id} value={id}>{id === 'responses' ? t('subscriptionAccess.responses') : t('subscriptionAccess.ui.tabs.' + id)}</TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="general" className="pt-4">
        <SubscriptionGeneralSettingsSection form={form} />
        <AccessBackup model={model} />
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
            {POLICY_LANGUAGES.map(l => <option key={l}>{l}</option>)}
          </select>
        </label>
        <Responses common rows={Object.values(policy.common ?? {})} onChange={common} />
      </TabsContent>
    </Tabs>
  )
}

function reorderResponseRules(rules: ResponseRule[], from: number, to: number) {
  const copy = [...rules]
  copy.splice(to, 0, ...copy.splice(from, 1))
  return copy
}

function LegacyResponses({ model, policy, update, canEdit }: AccessSectionProps & Pick<PolicyData, 'policy' | 'update'>) {
  const { navigate, t } = model
  const setRules = (rules: ResponseRule[]) => update({ ...policy, rules })
  if (!policy.rules.length) return null
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer text-sm">{t('accessEditor.legacy')} ({policy.rules.length})</summary>
      <SubscriptionResponsePolicyRules rules={policy.rules} canEdit={canEdit}
        onAdd={r => setRules([...policy.rules, r])}
        onUpdate={(i, r) => setRules(policy.rules.map((v, j) => (j === i ? r : v)))}
        onRemove={i => setRules(policy.rules.filter((_, j) => j !== i))}
        onMove={(i, j) => setRules(reorderResponseRules(policy.rules, i, j))}
        onEditMessages={() => navigate('/subscriptions/access/response-policies')}
      />
    </details>
  )
}

function AccessClients({ model, policy, update, canEdit }: AccessSectionProps & Pick<PolicyData, 'policy' | 'update'>) {
  const { clients, t } = model
  return <>
    <p className="text-muted-foreground text-sm">{t('accessEditor.happ')}</p>
    {clients.overlaps.length > 0 && (
      <p role="alert" className="text-destructive text-sm break-all">
        {t('accessEditor.overlap')} · {clients.overlaps.map(item => '#' + (item.index + 1) + ' ' + item.pattern).join(', ')}
      </p>
    )}
    <SubscriptionRulesSection ruleFields={clients.fields} rules={clients.values as SubscriptionRuleFormData[]}
      onMove={clients.onMove} onUpdateRule={clients.onUpdateRule} onRemoveRule={clients.onRemoveRule}
      onAddRule={clients.onAddRule} onResetToDefault={clients.onResetToDefault}
    />
    <LegacyResponses model={model} policy={policy} update={update} canEdit={canEdit} />
  </>
}

function BrowserAccessTabs({ model, active, onChange }: { model: AccessEditorModel; active: string; onChange: (tab: string) => void }) {
  const { t, form, isSaving, applications } = model
  return (
    <Tabs value={active} onValueChange={onChange}>
      <TabsList>
        {['browser', 'applications'].map(id => (
          <TabsTrigger key={id} value={id}>{t('subscriptionAccess.ui.tabs.' + id)}</TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="browser" className="pt-4">
        <SubscriptionBrowserDisplaySection form={form} />
      </TabsContent>
      <TabsContent value="applications" className="pt-4">
        <SubscriptionApplicationsSection {...applications} applications={applications.applications as SubscriptionApplicationFormData[]} isSaving={isSaving} />
      </TabsContent>
    </Tabs>
  )
}

function AccessIntegrations({ model, draft, policy, common }: {
  model: AccessEditorModel; draft: SubscriptionAccessSnapshot; policy: ResponsePolicy; common: PolicyData['common']
}) {
  return <>
    <SubscriptionWebhooks draft={draft} setDraft={change => model.setDraft(change(draft))} />
    <h3 className="text-sm font-medium">{model.t('accessEditor.webhook')}</h3>
    <Responses common rows={Object.values(policy.common ?? {})} onChange={common}
      reasons={['commercial_denied', 'payment_required', 'subscription_expired', 'webhook_timeout', 'service_unavailable']}
    />
  </>
}

function LoadedAccessEditor({ model, draft, catalog, section, canEdit, tabs }: ActiveAccessProps & {
  draft: SubscriptionAccessSnapshot; catalog: NonNullable<AccessEditorModel['catalog']['data']>;
  tabs: ReturnType<typeof useAccessTabs>
}) {
  const { t, setDraft, form, hwid, isSaving, conflict, clients, deviceValues } = model
  const policy = draft.config.response_policy
  const update = (response_policy: ResponsePolicy) => setDraft({ ...draft, config: { ...draft.config, response_policy } })
  const common = (rows: ResponseRule[]) => update({ ...policy, common: Object.fromEntries(rows.map(row => [row.reason, row])) })
  return (
    <AccessContext.Provider value={{ policy, update, catalog, clients: clients.values }}>
      <div className="w-full min-w-0 space-y-4 px-4 pt-4 pb-6" data-testid="subscription-delivery-settings">
        <Form {...form}>
          <AccessHeader model={model} section={section} canEdit={canEdit} />
          {conflict.length > 0 && (
            <p role="alert" className="text-destructive text-sm break-all">
              {t('subscriptionResponsePolicy.ui.errorConflict')} · {conflict.join(', ')}
            </p>
          )}
          <fieldset disabled={isSaving || (!canEdit && section !== 'simulator')} className="min-w-0 space-y-4">
            {section === 'general' && <GeneralAccessTabs model={model} policy={policy} update={update} common={common} {...tabs.general} />}
            {section === 'clients' && <AccessClients model={model} policy={policy} update={update} canEdit={canEdit} />}
            {section === 'response-policies' && <Presets />}
            {section === 'hwid' && <HwidPolicyFields form={hwid} Hint={SubscriptionInfoHint} />}
            {section === 'webhooks' && <AccessIntegrations model={model} draft={draft} policy={policy} common={common} />}
            {section === 'simulator' && <Simulator draft={{ ...draft, hwid: deviceValues, config: { ...draft.config, ...model.values } as SubscriptionAccessSnapshot['config'] }} />}
            {section === 'browser' && <BrowserAccessTabs model={model} {...tabs.browser} />}
          </fieldset>
        </Form>
      </div>
    </AccessContext.Provider>
  )
}

function useAccessTabs() {
  const [activeSection, setActiveSection] = useState('general')
  const [browserTab, setBrowserTab] = useState('browser')
  return {
    general: { active: activeSection, onChange: setActiveSection },
    browser: { active: browserTab, onChange: setBrowserTab },
  }
}

export function SubscriptionAccessEditor({ section, canEdit }: { section: string; canEdit: boolean }) {
  const model = useAccessEditor(canEdit)
  const tabs = useAccessTabs()
  const { query, catalog, draft, t } = model
  if (query.error || catalog.error) return <p role="alert">{t('settings.subscriptions.loadError')}</p>
  if (!draft || !catalog.data) return <SubscriptionSettingsSkeleton />
  return <LoadedAccessEditor model={model} draft={draft} catalog={catalog.data} section={section} canEdit={canEdit} tabs={tabs} />
}
