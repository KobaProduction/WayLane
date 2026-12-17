import type { ReactNode } from 'react'
import { FormSaveActions } from '@/shared/ui/form-save-actions'
import { Form } from '@/shared/ui/form'
import { Separator } from '@/shared/ui/separator'
import { useSubscriptionSettings } from '../model/use-subscription-settings'
import { SubscriptionApplicationSheet } from './subscription-application-sheet'
import { SubscriptionApplicationsSection } from './subscription-applications-section'
import { SubscriptionCustomVariablesSection } from './subscription-custom-variables-section'
import { SubscriptionGeneralSettingsSection } from './subscription-general-settings-section'
import { SubscriptionManualFormatsSection } from './subscription-manual-formats-section'
import { SubscriptionResponseHeadersSection } from './subscription-response-headers-section'
import { SubscriptionRulesSection } from './subscription-rules-section'
import { SubscriptionSettingsSkeleton } from './subscription-settings-skeleton'

export function SubscriptionSettingsForm({ navigation }: { navigation: ReactNode }) {
  const {
    form, isLoading, error, isSaving, isAddAppOpen, setIsAddAppOpen, sensors,
    onSubmit, onInvalid, handleDragEnd, handleCancel,
    ruleFields, addRule, removeRule, handleResetToDefault,
    applicationFields, addApplication, appendApplication, removeApplication, handleLoadOrResetApplications,
  } = useSubscriptionSettings()

  if (isLoading) {
    return <SubscriptionSettingsSkeleton />
  }

  if (error) {
    return (
      <div className="flex min-h-[400px] items-center justify-center p-4 sm:py-6 lg:py-8">
        <div className="space-y-3 text-center">
          <div className="text-lg text-red-500">⚠️</div>
          <p className="text-sm text-red-500">Error loading settings</p>
        </div>
      </div>
    )
  }

  return (
    <div className="w-full">
      {navigation}
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit, onInvalid)} className="space-y-6 p-4 sm:space-y-8 sm:py-6 lg:space-y-10 lg:py-8">
          <SubscriptionGeneralSettingsSection form={form} />

          <Separator className="my-3" />

          <div className="space-y-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-8 lg:space-y-0">
            <SubscriptionCustomVariablesSection form={form} />
            <Separator className="my-3 lg:hidden" />
            <SubscriptionResponseHeadersSection form={form} />
          </div>

          <Separator className="my-3" />

          <SubscriptionRulesSection
            form={form}
            ruleFields={ruleFields}
            sensors={sensors}
            onDragEnd={handleDragEnd}
            onResetToDefault={handleResetToDefault}
            onAddRule={addRule}
            onRemoveRule={removeRule}
            isSaving={isSaving}
          />

          <Separator className="my-3" />

          <SubscriptionApplicationsSection
            form={form}
            applicationFields={applicationFields}
            sensors={sensors}
            onDragEnd={handleDragEnd}
            onLoadOrReset={handleLoadOrResetApplications}
            onAddApplication={addApplication}
            onRemoveApplication={removeApplication}
          />

          <Separator className="my-3" />

          <SubscriptionManualFormatsSection form={form} />

          <FormSaveActions onCancel={handleCancel} isSaving={isSaving} />
        </form>
      </Form>

      <SubscriptionApplicationSheet
        variant="create"
        open={isAddAppOpen}
        onOpenChange={setIsAddAppOpen}
        onConfirm={app => {
          appendApplication(app)
          setIsAddAppOpen(false)
        }}
        isSaving={isSaving}
      />
    </div>
  )
}
