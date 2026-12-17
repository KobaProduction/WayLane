import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Webhook } from 'lucide-react'
import { hasPermission, useAdmin } from '@/entities/administrator'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { useDeviceWebhookEditor, type DeviceWebhookEditor, type WebhookAccessProps, type WebhookRow } from '../model/use-device-webhook-editor'
import { SubscriptionDeviceEvents } from './subscription-device-events'
import { SubscriptionInfoHint } from './subscription-info-hint'
import { WebhookDetailsDialog, WebhookEditorDialog } from './subscription-device-webhook-dialogs'

const endpointHost = (value: string) => {
  try {
    return new URL(value).host
  } catch {
    return value || '—'
  }
}

type WebhookViewProps = { model: DeviceWebhookEditor; canUpdate: boolean }
type WebhookRowProps = WebhookViewProps & { row: WebhookRow }

function MobileWebhookRow({ row, model: { setDetailRow, openEdit }, canUpdate }: WebhookRowProps) {
  const { t } = useTranslation()
  return (
    <section className="space-y-3 rounded-md border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h5 className="min-w-0 flex-1 text-sm font-medium">{row.title}</h5>
        <Badge variant={row.enabled ? 'secondary' : 'outline'}>{row.enabled ? t('subscriptionAccess.ui.webhooks.statusEnabled') : t('subscriptionAccess.ui.webhooks.statusDisabled')}</Badge>
      </div>
      <dl className="space-y-2 text-sm">
        <div className="space-y-1">
          <dt className="text-muted-foreground">{t('subscriptionAccess.ui.webhooks.endpoint')}</dt>
          <dd dir="ltr" className="font-mono text-xs break-all">
            {endpointHost(row.url)}
          </dd>
        </div>
        <div className="flex items-center gap-2">
          <dt className="text-muted-foreground">{t('subscriptionAccess.ui.webhooks.timeout')}</dt>
          <dd className="tabular-nums">{row.timeout === null ? '—' : `${row.timeout}s`}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => setDetailRow(row)}>
          {t('view', { defaultValue: 'View' })}
        </Button>
        {canUpdate && (
          <Button type="button" size="sm" onClick={() => openEdit(row.key)}>
            {t('edit')}
          </Button>
        )}
      </div>
    </section>
  )
}

function DesktopWebhookRow({ row, model: { setDetailRow, openEdit }, canUpdate }: WebhookRowProps) {
  const { t } = useTranslation()
  return (
    <TableRow className="cursor-pointer" onClick={() => setDetailRow(row)}>
      <TableCell className="font-medium">
        <Button
          type="button"
          variant="link"
          className="h-auto max-w-full justify-start p-0 text-left text-sm font-medium"
          onClick={event => {
            event.stopPropagation()
            setDetailRow(row)
          }}
        >
          {row.title}
        </Button>
      </TableCell>
      <TableCell>
        <code dir="ltr" className="block max-w-[20rem] truncate text-xs">
          {endpointHost(row.url)}
        </code>
      </TableCell>
      <TableCell>
        <Badge variant={row.enabled ? 'secondary' : 'outline'}>
          {row.enabled ? t('subscriptionAccess.ui.webhooks.statusEnabled') : t('subscriptionAccess.ui.webhooks.statusDisabled')}
        </Badge>
      </TableCell>
      <TableCell className="tabular-nums">{row.timeout === null ? '—' : `${row.timeout}s`}</TableCell>
      <TableCell className="text-right" onClick={event => event.stopPropagation()}>
        <Button type="button" variant="ghost" size="icon" aria-label={t('edit')} disabled={!canUpdate} onClick={() => openEdit(row.key)}>
          <Webhook className="size-4" />
        </Button>
      </TableCell>
    </TableRow>
  )
}

function DeviceWebhookList({ model, canUpdate }: WebhookViewProps) {
  const { t } = useTranslation()
  const { rows } = model
  return (
    <TabsContent value="webhooks" className="space-y-3 pt-4">
      <div className="flex items-center gap-2">
        <h4 className="text-sm font-medium">{t('subscriptionAccess.ui.webhooks.webhooksTab')}</h4>
        <SubscriptionInfoHint content={t('subscriptionAccess.ui.webhooks.fixedIntegrationsHelp')} />
      </div>
      <div className="space-y-2 sm:hidden" data-testid="subscription-webhook-mobile-list">
        {rows.map(row => <MobileWebhookRow key={row.key} row={row} model={model} canUpdate={canUpdate} />)}
      </div>
      <div className="hidden overflow-hidden rounded-md border sm:block">
        <Table className="min-w-[700px]">
          <TableHeader>
            <TableRow>
              <TableHead>{t('subscriptionAccess.ui.webhooks.integration')}</TableHead>
              <TableHead>{t('subscriptionAccess.ui.webhooks.endpoint')}</TableHead>
              <TableHead className="w-[110px]">{t('subscriptionAccess.ui.webhooks.status')}</TableHead>
              <TableHead className="w-[100px]">{t('subscriptionAccess.ui.webhooks.timeout')}</TableHead>
              <TableHead className="w-[56px] text-right">{t('actions', { defaultValue: 'Actions' })}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
          {rows.map(row => <DesktopWebhookRow key={row.key} row={row} model={model} canUpdate={canUpdate} />)}
          </TableBody>
        </Table>
      </div>
    </TabsContent>
  )
}

export function SubscriptionWebhooks(props: WebhookAccessProps) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const canUpdate = hasPermission(admin, 'settings', 'update')
  const [activeTab, setActiveTab] = useState('webhooks')
  const model = useDeviceWebhookEditor(props, canUpdate, t)
  const { draft } = props
  return (
    <div className="space-y-4">
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="h-auto w-full justify-start gap-1">
          <TabsTrigger value="webhooks">{t('subscriptionAccess.ui.webhooks.webhooksTab')}</TabsTrigger>
          <TabsTrigger value="events">{t('subscriptionAccess.ui.webhooks.eventsTab')}</TabsTrigger>
        </TabsList>
        <DeviceWebhookList model={model} canUpdate={canUpdate} />
        <TabsContent value="events" className="pt-4">
          <SubscriptionDeviceEvents webhookEnabled={draft.config.device_events.webhook_enabled} canUpdate={canUpdate} />
        </TabsContent>
      </Tabs>
      <WebhookEditorDialog model={model} canUpdate={canUpdate} />
      <WebhookDetailsDialog model={model} canUpdate={canUpdate} draft={draft} />
    </div>
  )
}
