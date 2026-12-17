import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSettingsContext } from '@/entities/settings'
import { SubscriptionInfoHint } from '@/features/subscriptions'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Form } from '@/shared/ui/form'
import { Tabs, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { useWebhookDestinations } from '../model/use-webhook-destinations'
import { useWebhookSettingsForm, useWebhookToggles } from '../model/use-webhook-settings'
import { NotificationThresholds } from './notification-thresholds'
import { WebhookDestinationDialogs } from './webhook-destination-dialogs'
import { WebhookDestinationList } from './webhook-destination-list'
import { WebhookGeneralFields } from './webhook-general-fields'

function WebhookSettingsHeader({ dirty, isSaving, enableWebhook, setDiscardOpen }: {
  dirty: boolean
  isSaving: boolean
  enableWebhook?: boolean
  setDiscardOpen: (open: boolean) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="text-base font-semibold">{t('subscriptionAccess.notifications')}</h2>
        <Badge variant={enableWebhook ? 'secondary' : 'outline'}>{enableWebhook ? t('subscriptionAccess.ui.webhooks.statusEnabled') : t('subscriptionAccess.ui.webhooks.statusDisabled')}</Badge>
        <SubscriptionInfoHint content={t('settings.webhook.general.description')} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={!dirty || isSaving} onClick={() => setDiscardOpen(true)}>{t('cancel')}</Button>
        <Button type="submit" disabled={!dirty || isSaving}>{isSaving ? t('saving') : t('save')}</Button>
      </div>
    </div>
  )
}

function WebhookDiscardDialog({ discardOpen, setDiscardOpen, handleCancel }: {
  discardOpen: boolean
  setDiscardOpen: (open: boolean) => void
  handleCancel: () => void
}) {
  const { t } = useTranslation()
  return (
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('subscriptionDeviceEvents.ui.discardTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('subscriptionDeviceEvents.ui.discardDescription')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('subscriptionDeviceEvents.ui.keepEditing')}</AlertDialogCancel>
          <AlertDialogAction onClick={() => { handleCancel(); setDiscardOpen(false) }}>{t('subscriptionDeviceEvents.ui.discardLoad')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export default function WebhookSettings() {
  const { t } = useTranslation()
  const context = useSettingsContext()
  const { isLoading, error, isSaving } = context
  const { form, dirty, handleCancel, onSubmit } = useWebhookSettingsForm(context)
  const { enableWebhook, daysLeft, usagePercent } = useWebhookToggles(form)
  const destinations = useWebhookDestinations(form, t)
  const [activeSection, setActiveSection] = useState('general')
  const [discardOpen, setDiscardOpen] = useState(false)

  if (isLoading) {
    return <div className="w-full px-4 py-6"><p className="text-sm text-muted-foreground">{t('loading', { defaultValue: 'Loading…' })}</p></div>
  }

  if (error) {
    return <div className="flex min-h-[300px] items-center justify-center p-4"><p className="text-sm text-destructive">{t('settings.webhook.loadError', { defaultValue: 'Failed to load notification settings.' })}</p></div>
  }

  return (
    <div className="w-full min-w-0 px-4 py-4" data-testid="notification-webhook-settings">
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <WebhookSettingsHeader dirty={dirty} isSaving={isSaving} enableWebhook={enableWebhook} setDiscardOpen={setDiscardOpen} />
          <Tabs value={activeSection} onValueChange={setActiveSection} className="min-w-0">
            <TabsList className="h-auto w-full justify-start gap-1 overflow-x-auto">
              <TabsTrigger value="general">{t('subscriptionAccess.ui.notifications.tabs.general')}</TabsTrigger>
              <TabsTrigger value="webhooks">{t('subscriptionAccess.ui.notifications.tabs.webhooks')}</TabsTrigger>
              <TabsTrigger value="triggers">{t('subscriptionAccess.ui.notifications.tabs.triggers')}</TabsTrigger>
            </TabsList>
            <WebhookGeneralFields form={form} />
            <WebhookDestinationList model={destinations} />
            <NotificationThresholds form={form} daysLeft={daysLeft} usagePercent={usagePercent} />
          </Tabs>
        </form>
      </Form>
      <WebhookDestinationDialogs model={destinations} />
      <WebhookDiscardDialog discardOpen={discardOpen} setDiscardOpen={setDiscardOpen} handleCancel={handleCancel} />
    </div>
  )
}
