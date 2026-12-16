import { SubscriptionDeviceEvents } from './subscription-device-events'
import { SubscriptionInfoHint } from './subscription-info-hint'
import { type SubscriptionAccessSnapshot, type CommercialAccessWebhookSettings, type DeviceEventSettings } from '@/features/subscriptions/subscription-access-contract'
import { validateCommercialAccessWebhookFields, validateWebhookFields } from '@/features/subscriptions/subscription-device-contract'
import { hasPermission } from '@/utils/rbac'
import { useAdmin } from '@/hooks/use-admin'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Webhook } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

type WebhookKind = 'commercial_access' | 'device_events'
type WebhookRow = {
  key: WebhookKind
  title: string
  enabled: boolean
  url: string
  timeout: number | null
  summary: string
}

type CommercialEditor = CommercialAccessWebhookSettings
type DeviceEventsEditor = DeviceEventSettings
type EditorDraft = {
  enabled: boolean
  webhook_url: string
  timeout_seconds?: number
  allow_private_network: boolean
}

const endpointHost = (value: string) => {
  try {
    return new URL(value).host
  } catch {
    return value || '—'
  }
}

export function SubscriptionWebhooks({ draft, setDraft }: { draft: SubscriptionAccessSnapshot; setDraft: (update: (value: SubscriptionAccessSnapshot) => SubscriptionAccessSnapshot) => void }) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const canUpdate = hasPermission(admin, 'settings', 'update')
  const [activeTab, setActiveTab] = useState('webhooks')
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingKind, setEditingKind] = useState<WebhookKind | null>(null)
  const [detailRow, setDetailRow] = useState<WebhookRow | null>(null)
  const [editorDraft, setEditorDraft] = useState<EditorDraft | null>(null)
  const [editorError, setEditorError] = useState('')

  const updateCommercial = (patch: Partial<CommercialEditor>) => {
    setDraft(current =>
      current
        ? {
            ...current,
            config: {
              ...current.config,
              commercial_access_webhook: { ...current.config.commercial_access_webhook, ...patch },
            },
          }
        : current,
    )
  }

  const updateDeviceEvents = (patch: Partial<DeviceEventsEditor>) => {
    setDraft(current =>
      current
        ? {
            ...current,
            config: {
              ...current.config,
              device_events: { ...current.config.device_events, ...patch },
            },
          }
        : current,
    )
  }

  const rows = useMemo<WebhookRow[]>(() => {
    if (!draft) return []
    const commercial = draft.config.commercial_access_webhook
    const device = draft.config.device_events
    return [
      {
        key: 'commercial_access',
        title: t('subscriptionAccess.ui.webhooks.commercialTitle'),
        enabled: commercial.enabled,
        url: commercial.webhook_url ?? '',
        timeout: commercial.timeout_seconds,
        summary: t('subscriptionAccess.ui.webhooks.commercialDescription'),
      },
      {
        key: 'device_events',
        title: t('subscriptionAccess.ui.webhooks.deviceTitle'),
        enabled: device.webhook_enabled,
        url: device.webhook_url ?? '',
        timeout: null,
        summary: t('subscriptionAccess.ui.webhooks.deviceDescription'),
      },
    ]
  }, [draft, t])

  const openEdit = (kind: WebhookKind) => {
    if (!draft || !canUpdate) return
    if (kind === 'commercial_access') {
      const config = draft.config.commercial_access_webhook
      setEditorDraft({
        enabled: config.enabled,
        webhook_url: config.webhook_url ?? '',
        timeout_seconds: config.timeout_seconds,
        allow_private_network: config.allow_private_network,
      })
    } else {
      const config = draft.config.device_events
      setEditorDraft({
        enabled: config.webhook_enabled,
        webhook_url: config.webhook_url ?? '',
        allow_private_network: config.allow_private_network ?? false,
      })
    }
    setEditingKind(kind)
    setEditorError('')
    setDetailRow(null)
    setEditorOpen(true)
  }

  const saveWebhookDraft = () => {
    if (!editingKind || !editorDraft || !draft) return
    const url = editorDraft.webhook_url.trim()
    const translate = (key: string, fallback: string) => t(`subscriptionDeviceEvents.ui.${key}`, { defaultValue: fallback })

    if (editingKind === 'commercial_access') {
      const config: CommercialAccessWebhookSettings = {
        enabled: editorDraft.enabled,
        webhook_url: url || null,
        timeout_seconds: Number(editorDraft.timeout_seconds ?? 4),
        allow_private_network: editorDraft.allow_private_network,
      }
      const problems = validateCommercialAccessWebhookFields(config, translate)
      if (problems.length) {
        setEditorError(problems.join(' '))
        return
      }
      updateCommercial(config)
    } else {
      const config: DeviceEventSettings = {
        webhook_enabled: editorDraft.enabled,
        webhook_url: url || null,
        allow_private_network: editorDraft.allow_private_network,
      }
      const problems = validateWebhookFields(config, translate)
      if (problems.length) {
        setEditorError(problems.join(' '))
        return
      }
      updateDeviceEvents(config)
    }
    setEditorOpen(false)
  }

  return (
    <div className="space-y-4">
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="h-auto w-full justify-start gap-1">
          <TabsTrigger value="webhooks">{t('subscriptionAccess.ui.webhooks.webhooksTab')}</TabsTrigger>
          <TabsTrigger value="events">{t('subscriptionAccess.ui.webhooks.eventsTab')}</TabsTrigger>
        </TabsList>
        <TabsContent value="webhooks" className="space-y-3 pt-4">
          <div className="flex items-center gap-2">
            <h4 className="text-sm font-medium">{t('subscriptionAccess.ui.webhooks.webhooksTab')}</h4>
            <SubscriptionInfoHint content={t('subscriptionAccess.ui.webhooks.fixedIntegrationsHelp')} />
          </div>
          <div className="space-y-2 sm:hidden" data-testid="subscription-webhook-mobile-list">
            {rows.map(row => (
              <section key={row.key} className="space-y-3 rounded-md border p-3">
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
            ))}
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
                {rows.map(row => (
                  <TableRow key={row.key} className="cursor-pointer" onClick={() => setDetailRow(row)}>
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
                ))}
              </TableBody>
            </Table>
          </div>
        </TabsContent>
        <TabsContent value="events" className="pt-4">
          <SubscriptionDeviceEvents webhookEnabled={draft.config.device_events.webhook_enabled} canUpdate={canUpdate} />
        </TabsContent>
      </Tabs>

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
    </div>
  )
}
