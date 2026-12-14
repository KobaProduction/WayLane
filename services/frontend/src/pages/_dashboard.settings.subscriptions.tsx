import { buildDefaultApplications } from '@/features/subscriptions/components/default-applications-catalog'
import { SubscriptionApplicationsSection } from '@/features/subscriptions/components/subscription-applications-section'
import { SubscriptionBrowserDisplaySection } from '@/features/subscriptions/components/subscription-browser-display-section'
import { SubscriptionCustomVariablesSection } from '@/features/subscriptions/components/subscription-custom-variables-section'
import { SubscriptionGeneralSettingsSection } from '@/features/subscriptions/components/subscription-general-settings-section'
import { SubscriptionManualFormatsSection } from '@/features/subscriptions/components/subscription-manual-formats-section'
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
import { useSettingsContext } from './_dashboard.settings'

export default function SubscriptionSettings() {
  const { t } = useTranslation()
  const { settings, isLoading, error, updateSettings, isSaving } = useSettingsContext()
  const [activeSection, setActiveSection] = useState('general')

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
      manual_sub_request: {
        links: true,
        links_base64: true,
        xray: true,
        wireguard: true,
        sing_box: true,
        clash: true,
        clash_meta: true,
        outline: true,
      },
    },
  })

  const {
    fields: ruleFields,
    append: appendRule,
    remove: removeRule,
    move: moveRule,
    update: updateRule,
    replace: replaceRules,
  } = useFieldArray({ control: form.control, name: 'rules' })

  const {
    fields: applicationFields,
    append: appendApplication,
    remove: removeApplication,
    move: moveApplication,
    update: updateApplication,
    replace: replaceApplications,
  } = useFieldArray({ control: form.control, name: 'applications' })

  const toFormValues = useCallback((subscriptionData: NonNullable<typeof settings>['subscription']): SubscriptionFormInput => ({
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
    response_headers: Object.fromEntries(
      Object.entries(subscriptionData?.response_headers || {}).map(([key, value]) => [
        key,
        typeof value === 'string' ? value : JSON.stringify(value),
      ]),
    ),
    header_placement: subscriptionData?.header_placement ?? 'header',
    rules: subscriptionData?.rules?.map((rule: ApiSubRule) => ({
      pattern: rule.pattern,
      target: rule.target,
      response_headers: Object.fromEntries(
        Object.entries(rule.response_headers || {}).map(([key, value]) => [
          key,
          typeof value === 'string' ? value : JSON.stringify(value),
        ]),
      ),
    })) || [],
    applications: subscriptionData?.applications || [],
    manual_sub_request: {
      links: subscriptionData?.manual_sub_request?.links ?? true,
      links_base64: subscriptionData?.manual_sub_request?.links_base64 ?? true,
      xray: subscriptionData?.manual_sub_request?.xray ?? true,
      wireguard: subscriptionData?.manual_sub_request?.wireguard ?? true,
      sing_box: subscriptionData?.manual_sub_request?.sing_box ?? true,
      clash: subscriptionData?.manual_sub_request?.clash ?? true,
      clash_meta: subscriptionData?.manual_sub_request?.clash_meta ?? true,
      outline: subscriptionData?.manual_sub_request?.outline ?? true,
    },
  }), [])

  useEffect(() => {
    if (settings?.subscription && !form.formState.isDirty) {
      form.reset(toFormValues(settings.subscription))
    }
  }, [settings, form, toFormValues])

  const onSubmit = async (data: SubscriptionFormData) => {
    try {
      const processedRules = (data.rules || []).map(rule => ({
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

      const submitted = form.getValues()
      await updateSettings(filteredData)
      if (JSON.stringify(form.getValues()) === JSON.stringify(submitted)) {
        form.reset(submitted)
      }
    } catch {
      // Error handling is done in the parent settings context.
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
    if (settings?.subscription) {
      form.reset(toFormValues(settings.subscription))
      toast.success(t('settings.subscriptions.cancelSuccess'))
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
  const applicationValues = form.watch('applications') || []
  const dirty = form.formState.isDirty

  if (isLoading) return <SubscriptionSettingsSkeleton />

  if (error) {
    return (
      <div className="flex min-h-[400px] items-center justify-center p-4">
        <p className="text-sm text-destructive">{t('settings.subscriptions.loadError', { defaultValue: 'Failed to load subscription settings' })}</p>
      </div>
    )
  }

  return (
    <div className="w-full min-w-0 px-4 pb-6 pt-4" data-testid="subscription-delivery-settings">
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit, onInvalid)} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">{t(`subscriptionAccess.ui.tabs.${activeSection}`)}</p>
              <p className="text-xs text-muted-foreground" role="status">
                {dirty ? t('subscriptionAccess.ui.status.unsaved') : t('subscriptionAccess.ui.status.saved')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" disabled={!dirty || isSaving} onClick={handleCancel}>{t('cancel')}</Button>
              <Button type="submit" disabled={!dirty || isSaving}>{isSaving ? t('saving') : t('save')}</Button>
            </div>
          </div>

          <Tabs value={activeSection} onValueChange={setActiveSection} className="min-w-0">
            <TabsList className="h-auto w-full justify-start gap-1 overflow-x-auto">
              <TabsTrigger value="general">{t('subscriptionAccess.ui.tabs.general')}</TabsTrigger>
              <TabsTrigger value="browser">{t('subscriptionAccess.ui.tabs.browser')}</TabsTrigger>
              <TabsTrigger value="rules">{t('subscriptionAccess.ui.tabs.rules')}</TabsTrigger>
              <TabsTrigger value="headers">{t('subscriptionAccess.ui.tabs.headers')}</TabsTrigger>
              <TabsTrigger value="applications">{t('subscriptionAccess.ui.tabs.applications')}</TabsTrigger>
              <TabsTrigger value="formats">{t('subscriptionAccess.ui.tabs.formats')}</TabsTrigger>
            </TabsList>

            <TabsContent value="general" className="pt-4">
              <SubscriptionGeneralSettingsSection form={form} />
            </TabsContent>
            <TabsContent value="browser" className="pt-4">
              <SubscriptionBrowserDisplaySection form={form} />
            </TabsContent>
            <TabsContent value="rules" className="pt-4">
              <SubscriptionRulesSection
                ruleFields={ruleFields}
                rules={ruleValues as SubscriptionRuleFormData[]}
                onMove={moveRule}
                onResetToDefault={handleResetToDefault}
                onAddRule={appendRule}
                onUpdateRule={updateRule}
                onRemoveRule={removeRule}
              />
            </TabsContent>
            <TabsContent value="headers" className="space-y-8 pt-4">
              <SubscriptionCustomVariablesSection form={form} />
              <SubscriptionResponseHeadersSection form={form} />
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
            <TabsContent value="formats" className="pt-4">
              <SubscriptionManualFormatsSection form={form} />
            </TabsContent>
          </Tabs>
        </form>
      </Form>
    </div>
  )
}
