import { useBeforeUnload, useBlocker, useSearchParams, Link, Navigate } from 'react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  accessQueryKey, getSubscriptionAccess, saveSubscriptionAccess,
} from '../subscription-access-contract'
import type {
  CommercialAccessWebhookSettings, DeviceEventSettings, SubscriptionAccessSnapshot,
} from '../subscription-access-contract'
import {
  validateCommercialAccessWebhookFields, validateWebhookFields,
} from '../subscription-device-contract'
import { SubscriptionDeviceEvents } from './subscription-device-events'

export function SubscriptionWebhooks({ canUpdate = true }: { canUpdate?: boolean }) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const [params, setParams] = useSearchParams()
  const selectedTab = params.get('tab')
  const tab = selectedTab === 'events' ? 'events' : 'webhook'
  const [saved, setSaved] = useState<SubscriptionAccessSnapshot | null>(null)
  const [draft, setDraft] = useState<{
    device_events: DeviceEventSettings
    commercial_access_webhook: CommercialAccessWebhookSettings
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [reloadOpen, setReloadOpen] = useState(false)
  const request = useRef(0)
  const dirty = Boolean(saved && draft && (
    JSON.stringify(saved.config.device_events) !== JSON.stringify(draft.device_events) ||
    JSON.stringify(saved.config.commercial_access_webhook) !== JSON.stringify(draft.commercial_access_webhook)
  ))

  const loadConfig = useCallback(async () => {
    const currentRequest = ++request.current
    setLoading(true)
    setError('')
    try {
      const current = await getSubscriptionAccess()
      if (request.current !== currentRequest) return
      const deviceEvents = current.config.device_events ?? {
        webhook_enabled: false, webhook_url: null, allow_private_network: false,
      }
      const commercialAccess = current.config.commercial_access_webhook ?? {
        enabled: false, webhook_url: null, timeout_seconds: 4, allow_private_network: false,
      }
      setSaved(current)
      setDraft({
        device_events: deviceEvents,
        commercial_access_webhook: commercialAccess,
      })
      queryClient.setQueryData(accessQueryKey, current)
      setConflict(false)
    } catch (reason) {
      if (request.current === currentRequest) {
        setError((reason as { status?: number }).status === 403
          ? i18n.t('subscriptionDeviceEvents.ui.permissionDenied')
          : i18n.t('subscriptionDeviceEvents.ui.backendUnavailable'))
      }
    } finally {
      if (request.current === currentRequest) setLoading(false)
    }
  }, [queryClient, i18n])

  useEffect(() => {
    void loadConfig()
    return () => { request.current += 1 }
  }, [loadConfig])

  const navigationBlocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && currentLocation.pathname !== nextLocation.pathname,
  )
  useBeforeUnload(useCallback(event => {
    if (!dirty) return
    event.preventDefault()
    event.returnValue = ''
  }, [dirty]))

  const translate = (key: string, defaultValue: string) => t(`subscriptionDeviceEvents.ui.${key}`, { defaultValue })
  const problems = draft ? [
    ...validateWebhookFields(draft.device_events, translate),
    ...validateCommercialAccessWebhookFields(draft.commercial_access_webhook, translate),
  ] : []

  function updateDeviceEvents(patch: Partial<DeviceEventSettings>) {
    if (!canUpdate) return
    setDraft(current => current ? {
      ...current,
      device_events: { ...current.device_events, ...patch },
    } : current)
    setError('')
  }

  function updateCommercialAccess(patch: Partial<CommercialAccessWebhookSettings>) {
    if (!canUpdate) return
    setDraft(current => current ? {
      ...current,
      commercial_access_webhook: { ...current.commercial_access_webhook, ...patch },
    } : current)
    setError('')
  }

  async function save() {
    if (!canUpdate || !saved || !draft || !dirty || saving || conflict || problems.length) return
    setSaving(true)
    const submitted = draft
    try {
      const persisted = await saveSubscriptionAccess({
        ...saved,
        config: {
          ...saved.config,
          device_events: submitted.device_events,
          commercial_access_webhook: submitted.commercial_access_webhook,
        },
      })
      setSaved(persisted)
      setDraft(current => current === submitted ? {
        device_events: persisted.config.device_events,
        commercial_access_webhook: persisted.config.commercial_access_webhook,
      } : current)
      queryClient.setQueryData(accessQueryKey, persisted)
      setError('')
      setConflict(false)
      toast.success(t('subscriptionAccess.deviceSaved'))
    } catch (reason) {
      const failure = reason as { status?: number; data?: { detail?: string } }
      if (failure.status === 409) setConflict(true)
      setError(failure.status === 409 ? t('subscriptionDeviceEvents.ui.conflictDesc')
        : failure.data?.detail ?? t('subscriptionDeviceEvents.ui.unknownError'))
    } finally {
      setSaving(false)
    }
  }

  function changeTab(next: string) {
    const query = new URLSearchParams(params)
    if (next === 'webhook') query.delete('tab')
    else query.set('tab', 'events')
    query.delete('scenario')
    setParams(query)
  }

  if (selectedTab === 'messages' || selectedTab === 'preview') {
    return <Navigate to={`/subscriptions/access/response-policies${selectedTab === 'preview' ? '?tab=preview' : '?tab=messages'}`} replace />
  }

  return (
    <div className="min-w-0 space-y-4 px-4 py-4" data-testid="subscription-device-admission">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-4">
        <div className="space-y-1">
          <h3 className="font-semibold">{t('subscriptionDeviceEvents.ui.webhookHeading')}</h3>
          <p className="text-sm text-muted-foreground">{t('subscriptionDeviceEvents.ui.webhookDescription')}</p>
          <p className="text-xs text-muted-foreground" role="status">
            {loading ? t('subscriptionDeviceEvents.ui.loadingSettings')
              : dirty ? t('subscriptionDeviceEvents.ui.unsaved') : t('subscriptionDeviceEvents.ui.clean')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={loading || saving} onClick={() => dirty ? setReloadOpen(true) : void loadConfig()}>
            {t('subscriptionDeviceEvents.ui.reload')}
          </Button>
          {canUpdate && <Button type="button" size="sm" disabled={!dirty || loading || saving || conflict || problems.length > 0} onClick={() => void save()}>
            {saving ? t('subscriptionDeviceEvents.ui.saving') : t('subscriptionDeviceEvents.ui.saveChanges')}
          </Button>}
        </div>
      </div>
      {!canUpdate && <p role="status" className="text-sm text-muted-foreground">{t('subscriptionDeviceEvents.ui.readOnly')}</p>}
      {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}
      {conflict && <Button type="button" variant="outline" onClick={() => setReloadOpen(true)}>{t('subscriptionDeviceEvents.ui.loadServer')}</Button>}
      {problems.length > 0 && <ul role="alert" className="list-disc space-y-1 pl-6 text-sm text-destructive">
        {problems.map(problem => <li key={problem}>{problem}</li>)}
      </ul>}
      <Tabs value={tab} onValueChange={changeTab} className="space-y-4">
        <TabsList aria-label={t('subscriptionDeviceEvents.ui.sections')} className="h-auto w-full justify-start gap-1">
          <TabsTrigger value="webhook">{t('subscriptionDeviceEvents.ui.webhookHeading')}</TabsTrigger>
          <TabsTrigger value="events">{t('subscriptionDeviceEvents.ui.eventsTab')}</TabsTrigger>
        </TabsList>
        <TabsContent value="webhook" className="space-y-4">
          {draft && <>
            <section className="space-y-4 rounded-lg border p-4">
              <div className="space-y-1">
                <h4 className="font-semibold">{t('subscriptionDeviceEvents.ui.commercialAccessTitle')}</h4>
                <p className="text-sm text-muted-foreground">{t('subscriptionDeviceEvents.ui.commercialAccessDescription')}</p>
              </div>
              <label className="flex items-center gap-3 text-sm">
                <Switch
                  aria-label={t('subscriptionDeviceEvents.ui.commercialAccessEnabled')}
                  checked={draft.commercial_access_webhook.enabled}
                  disabled={!canUpdate || saving}
                  onCheckedChange={enabled => updateCommercialAccess({ enabled })}
                />
                {t('subscriptionDeviceEvents.ui.commercialAccessEnabled')}
              </label>
              <label className="block space-y-2 text-sm">
                <span>{t('subscriptionDeviceEvents.ui.commercialAccessURL')}</span>
                <Input
                  type="url"
                  aria-label={t('subscriptionDeviceEvents.ui.commercialAccessURL')}
                  autoComplete="off"
                  disabled={!canUpdate || saving}
                  maxLength={2048}
                  value={draft.commercial_access_webhook.webhook_url ?? ''}
                  onChange={event => updateCommercialAccess({ webhook_url: event.target.value || null })}
                />
              </label>
              <label className="block space-y-2 text-sm">
                <span>{t('subscriptionDeviceEvents.ui.commercialAccessTimeout')}</span>
                <Input
                  type="number"
                  aria-label={t('subscriptionDeviceEvents.ui.commercialAccessTimeout')}
                  min={1}
                  max={10}
                  step={1}
                  disabled={!canUpdate || saving}
                  value={String(draft.commercial_access_webhook.timeout_seconds)}
                  onChange={event => updateCommercialAccess({
                    timeout_seconds: Math.max(1, Math.min(10, Number(event.target.value) || 1)),
                  })}
                />
              </label>
              <label className="flex items-center gap-3 text-sm">
                <Switch
                  aria-label={t('subscriptionDeviceEvents.ui.commercialAccessPrivateNetwork')}
                  checked={draft.commercial_access_webhook.allow_private_network}
                  disabled={!canUpdate || saving}
                  onCheckedChange={allow_private_network => updateCommercialAccess({ allow_private_network })}
                />
                {t('subscriptionDeviceEvents.ui.commercialAccessPrivateNetwork')}
              </label>
            </section>
            <section className="space-y-4 rounded-lg border p-4">
              <div className="space-y-1">
                <h4 className="font-semibold">{t('subscriptionDeviceEvents.ui.deviceWebhookTitle')}</h4>
                <p className="text-sm text-muted-foreground">{t('subscriptionDeviceEvents.ui.webhookSecurity')}</p>
              </div>
              <label className="flex items-center gap-3 text-sm">
                <Switch
                  aria-label={t('subscriptionDeviceEvents.ui.sendDeviceEvents')}
                  checked={draft.device_events.webhook_enabled}
                  disabled={!canUpdate || saving}
                  onCheckedChange={webhook_enabled => updateDeviceEvents({ webhook_enabled })}
                />
                {t('subscriptionDeviceEvents.ui.sendDeviceEvents')}
              </label>
              <label className="block space-y-2 text-sm">
                <span>{t('subscriptionDeviceEvents.ui.webhookURL')}</span>
                <Input
                  type="url"
                  aria-label={t('subscriptionDeviceEvents.ui.webhookURL')}
                  autoComplete="off"
                  disabled={!canUpdate || saving}
                  maxLength={2048}
                  value={draft.device_events.webhook_url ?? ''}
                  onChange={event => updateDeviceEvents({ webhook_url: event.target.value || null })}
                />
              </label>
              <label className="flex items-center gap-3 text-sm">
                <Switch
                  aria-label={t('subscriptionDeviceEvents.ui.deviceWebhookPrivateNetwork')}
                  checked={draft.device_events.allow_private_network ?? false}
                  disabled={!canUpdate || saving}
                  onCheckedChange={allow_private_network => updateDeviceEvents({ allow_private_network })}
                />
                {t('subscriptionDeviceEvents.ui.deviceWebhookPrivateNetwork')}
              </label>
            </section>
          </>}
          <p className="text-xs text-muted-foreground">
            <Link className="text-primary underline underline-offset-4" to="/subscriptions/access/response-policies">
              {t('subscriptionAccess.responses')}
            </Link>
            {' · '}{t('subscriptionDeviceEvents.ui.webhookSaveNote')}
          </p>
        </TabsContent>
        <TabsContent value="events">
          <SubscriptionDeviceEvents webhookEnabled={Boolean(saved?.config.device_events.webhook_enabled)} canUpdate={canUpdate} />
        </TabsContent>
      </Tabs>
      <AlertDialog open={reloadOpen} onOpenChange={setReloadOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('subscriptionDeviceEvents.ui.discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('subscriptionDeviceEvents.ui.discardDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('subscriptionDeviceEvents.ui.keepEditing')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void loadConfig()}>{t('subscriptionDeviceEvents.ui.discardLoad')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={navigationBlocker.state === 'blocked'} onOpenChange={open => { if (!open && navigationBlocker.state === 'blocked') navigationBlocker.reset() }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('subscriptionDeviceEvents.ui.discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('subscriptionDeviceEvents.ui.discardDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => { if (navigationBlocker.state === 'blocked') navigationBlocker.reset() }}>{t('subscriptionDeviceEvents.ui.keepEditing')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (navigationBlocker.state === 'blocked') navigationBlocker.proceed() }}>{t('subscriptionDeviceEvents.ui.discardLoad')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
