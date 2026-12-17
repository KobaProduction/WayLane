import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Input } from '@/shared/ui/input'
import { Switch } from '@/shared/ui/switch'
import type { DeviceWebhookEditor, WebhookAccessProps } from '../model/use-device-webhook-editor'
import { SubscriptionInfoHint } from './subscription-info-hint'

type WebhookDialogProps = { model: DeviceWebhookEditor; canUpdate: boolean }

export function WebhookEditorDialog({ model, canUpdate }: WebhookDialogProps) {
  const { t } = useTranslation()
  const { editorOpen, setEditorOpen, editingKind, editorDraft, setEditorDraft, editorError, setEditorError, saveWebhookDraft } = model
  return (
    <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <DialogTitle>{editingKind === 'commercial_access' ? t('subscriptionAccess.ui.webhooks.editCommercial') : t('subscriptionAccess.ui.webhooks.editDevice')}</DialogTitle>
            <SubscriptionInfoHint content={editingKind === 'commercial_access' ? t('subscriptionAccess.ui.webhooks.commercialDescription') : t('subscriptionAccess.ui.webhooks.deviceDescription')} />
          </div>
        </DialogHeader>
        {editorDraft && (
          <div className="space-y-4">
            <div className="flex items-center justify-between rounded-md border px-3 py-3">
              <span className="text-sm font-medium">{t('subscriptionAccess.ui.webhooks.enabled')}</span>
              <Switch checked={editorDraft.enabled} disabled={!canUpdate} onCheckedChange={enabled => setEditorDraft(current => (current ? { ...current, enabled } : current))} />
            </div>
            <label className="block space-y-1.5 text-sm">
              <span>{t('subscriptionAccess.ui.webhooks.endpointUrl')}</span>
              <Input
                value={editorDraft.webhook_url}
                dir="ltr"
                placeholder="https://example.com/webhook"
                disabled={!canUpdate}
                onChange={event => {
                  setEditorDraft(current => (current ? { ...current, webhook_url: event.target.value } : current))
                  setEditorError('')
                }}
              />
            </label>
            {editingKind === 'commercial_access' && (
              <label className="block space-y-1.5 text-sm">
                <span className="flex items-center gap-2">
                  {t('subscriptionAccess.ui.webhooks.timeout')}
                  <SubscriptionInfoHint content={t('subscriptionAccess.ui.webhooks.timeoutDescription')} />
                </span>
                <Input
                  type="number"
                  min={1}
                  max={10}
                  step={1}
                  value={String(editorDraft.timeout_seconds ?? 4)}
                  disabled={!canUpdate}
                  onChange={event => setEditorDraft(current => (current ? { ...current, timeout_seconds: Number(event.target.value) } : current))}
                />
              </label>
            )}
            <div className="flex items-start justify-between gap-3 rounded-md border px-3 py-3">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium">{t('subscriptionAccess.ui.webhooks.allowPrivateNetwork')}</span>
                <SubscriptionInfoHint content={t('subscriptionAccess.ui.webhooks.allowPrivateNetworkDescription')} />
              </div>
              <Switch
                checked={editorDraft.allow_private_network}
                disabled={!canUpdate}
                onCheckedChange={allow_private_network => setEditorDraft(current => (current ? { ...current, allow_private_network } : current))}
              />
            </div>
            {editorError && (
              <p role="alert" className="text-destructive text-sm">
                {editorError}
              </p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>
            {t('cancel')}
          </Button>
          {canUpdate && (
            <Button type="button" onClick={saveWebhookDraft}>
              {t('accessEditor.apply')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function WebhookDetailsDialog({ model, canUpdate, draft }: WebhookDialogProps & Pick<WebhookAccessProps, 'draft'>) {
  const { t } = useTranslation()
  const { detailRow, setDetailRow, openEdit } = model
  return (
    <Dialog
      open={detailRow !== null}
      onOpenChange={open => {
        if (!open) setDetailRow(null)
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <DialogTitle>{detailRow?.title}</DialogTitle>
            {detailRow?.summary && <SubscriptionInfoHint content={detailRow.summary} />}
          </div>
        </DialogHeader>
        {detailRow && (
          <dl className="divide-y rounded-md border text-sm">
            <div className="grid gap-1 px-3 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
              <dt className="text-muted-foreground">{t('subscriptionAccess.ui.webhooks.status')}</dt>
              <dd>{detailRow.enabled ? t('subscriptionAccess.ui.webhooks.statusEnabled') : t('subscriptionAccess.ui.webhooks.statusDisabled')}</dd>
            </div>
            <div className="grid gap-1 px-3 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
              <dt className="text-muted-foreground">{t('subscriptionAccess.ui.webhooks.endpointUrl')}</dt>
              <dd className="font-mono text-xs break-all">{detailRow.url || '—'}</dd>
            </div>
            {detailRow.timeout !== null && (
              <div className="grid gap-1 px-3 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{t('subscriptionAccess.ui.webhooks.timeout')}</dt>
                <dd>{detailRow.timeout}s</dd>
              </div>
            )}
            {detailRow.key === 'commercial_access' && (
              <div className="grid gap-1 px-3 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{t('subscriptionAccess.ui.webhooks.allowPrivateNetwork')}</dt>
                <dd>{draft.config.commercial_access_webhook.allow_private_network ? t('subscriptionAccess.ui.webhooks.statusEnabled') : t('subscriptionAccess.ui.webhooks.statusDisabled')}</dd>
              </div>
            )}
            {detailRow.key === 'device_events' && (
              <div className="grid gap-1 px-3 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{t('subscriptionAccess.ui.webhooks.allowPrivateNetwork')}</dt>
                <dd>{draft.config.device_events.allow_private_network ? t('subscriptionAccess.ui.webhooks.statusEnabled') : t('subscriptionAccess.ui.webhooks.statusDisabled')}</dd>
              </div>
            )}
          </dl>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setDetailRow(null)}>
            {t('subscriptionAccess.ui.close')}
          </Button>
          {canUpdate && (
            <Button type="button" onClick={() => detailRow && openEdit(detailRow.key)}>
              {t('edit')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
