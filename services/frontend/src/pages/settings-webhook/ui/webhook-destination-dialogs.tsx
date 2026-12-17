import { useTranslation } from 'react-i18next'
import { SubscriptionInfoHint } from '@/features/subscriptions'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import type { WebhookDestinations } from '../model/use-webhook-destinations'

export function WebhookDestinationDialogs({ model }: { model: WebhookDestinations }) {
  const { t } = useTranslation()
  const {
    webhookEditorOpen, setWebhookEditorOpen, editingWebhookIndex, detailWebhook, setDetailWebhook, deleteWebhookIndex, setDeleteWebhookIndex,
    draftUrl, setDraftUrl, draftSecret, setDraftSecret, webhookError, setWebhookError, saveWebhook, openEditWebhook, removeWebhookFromDraft,
  } = model
  return <>
    <Dialog open={webhookEditorOpen} onOpenChange={setWebhookEditorOpen}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{editingWebhookIndex === null
            ? t('settings.webhook.webhooks.add')
            : t('subscriptionAccess.ui.notifications.webhooks.edit', { defaultValue: 'Edit webhook' })}</DialogTitle>
          <DialogDescription>{t('settings.webhook.webhooks.description')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <label className="block space-y-1.5 text-sm">
            <span>{t('settings.webhook.webhooks.url')}</span>
            <Input value={draftUrl} onChange={event => { setDraftUrl(event.target.value); setWebhookError('') }} placeholder="https://example.com/webhook" dir="ltr" />
            {webhookError && <span className="text-xs text-destructive">{webhookError}</span>}
          </label>
          <label className="block space-y-1.5 text-sm">
            <span className="flex items-center gap-2">
              {t('settings.webhook.webhooks.secret')}
              <SubscriptionInfoHint content={t('subscriptionAccess.ui.notifications.webhooks.secretDescription', { defaultValue: 'Used to authenticate outbound notifications.' })} />
            </span>
            <Input type="password" value={draftSecret} onChange={event => { setDraftSecret(event.target.value); setWebhookError('') }} placeholder={t('settings.webhook.webhooks.secretPlaceholder')} autoComplete="new-password" />
            {editingWebhookIndex !== null && <span className="text-xs text-muted-foreground">{t('subscriptionAccess.ui.notifications.webhooks.secretKeep', { defaultValue: 'Leave blank to keep the current secret.' })}</span>}
          </label>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setWebhookEditorOpen(false)}>{t('cancel')}</Button>
          <Button type="button" onClick={saveWebhook}>{t('save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog open={detailWebhook !== null} onOpenChange={open => { if (!open) setDetailWebhook(null) }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader><DialogTitle>{t('subscriptionAccess.ui.notifications.webhooks.details', { defaultValue: 'Webhook details' })}</DialogTitle></DialogHeader>
        {detailWebhook && (
          <dl className="divide-y rounded-md border text-sm">
            <div className="grid gap-1 px-3 py-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
              <dt className="text-muted-foreground">{t('settings.webhook.webhooks.url')}</dt>
              <dd className="break-all font-mono text-xs">{detailWebhook.url}</dd>
            </div>
            <div className="grid gap-1 px-3 py-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
              <dt className="text-muted-foreground">{t('settings.webhook.webhooks.secret')}</dt>
              <dd>{detailWebhook.secret ? t('subscriptionAccess.ui.notifications.webhooks.secretConfigured', { defaultValue: 'Configured' }) : t('subscriptionAccess.ui.notifications.webhooks.secretMissing', { defaultValue: 'Missing' })}</dd>
            </div>
          </dl>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setDetailWebhook(null)}>{t('subscriptionAccess.ui.close')}</Button>
          <Button type="button" variant="destructive" onClick={() => { setDeleteWebhookIndex(detailWebhook?.index ?? null); setDetailWebhook(null) }}>{t('delete')}</Button>
          <Button type="button" onClick={() => detailWebhook && openEditWebhook(detailWebhook.index)}>{t('edit')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <AlertDialog open={deleteWebhookIndex !== null} onOpenChange={open => { if (!open) setDeleteWebhookIndex(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('subscriptionAccess.ui.notifications.webhooks.deleteTitle', { defaultValue: 'Delete webhook?' })}</AlertDialogTitle>
          <AlertDialogDescription>{t('subscriptionAccess.ui.notifications.webhooks.deleteConfirm', { defaultValue: 'This endpoint will be removed from the unsaved configuration.' })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={removeWebhookFromDraft}>{t('delete')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}
