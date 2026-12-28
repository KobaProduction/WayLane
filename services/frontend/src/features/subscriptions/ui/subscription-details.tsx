import { SUBSCRIPTION_QUERY_KEY, type Subscription, readSubscription, SubscriptionStatusBadge } from '@/entities/subscription'
import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { isOwner, useAdmin } from '@/entities/administrator'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Textarea } from '@/shared/ui/textarea'
import { patchProductSubscription } from '../api/product-subscriptions'
import {
  isSubscriptionDraftChanged, safeSubscriptionDetail, subscriptionEditDraft, subscriptionErrorStatus,
  subscriptionPatch, trafficLimitBytes, trafficLimitInput, trafficUnits, validSubscriptionLimit,
} from '../model/subscription-edit'
import { TabsContent } from '@/shared/ui/tabs'
import { SubscriptionGroupPicker } from './subscription-group-picker'
import { SubscriptionTrafficUsage } from './subscription-traffic-usage'
import { SubscriptionDeviceUsage, inheritedDeviceLimit } from './subscription-device-usage'

type DetailProps = {
  uuid: string
  close: () => void
  restoreFocus: () => void
  renderContent: (item: Subscription, saving: boolean) => ReactNode
}

type SettingsProps = {
  item: Subscription
  close: () => void
  busy: boolean
  copyLink: ReactNode
  actions: ReactNode
}

type EditState = ReturnType<typeof useEditForm>

function subscriptionEditKey(uuid: string) {
  return [...SUBSCRIPTION_QUERY_KEY, 'edit', uuid]
}

function useEditForm(item: Subscription, version: string, close: () => void) {
  const [initial] = useState(() => subscriptionEditDraft(item))
  const [pinnedVersion] = useState(version)
  const [initialGroupNames] = useState(() => Object.fromEntries((item.edit_group_options ?? []).map(group => [group.id, group.name])))
  const [draft, setDraft] = useState(initial)
  const cache = useQueryClient()
  const write = useMutation({
    mutationKey: subscriptionEditKey(item.uuid),
    mutationFn: () => patchProductSubscription(item.uuid, subscriptionPatch(pinnedVersion, initial, draft)),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: SUBSCRIPTION_QUERY_KEY }); close() },
    retry: false,
  })
  const stale = subscriptionErrorStatus(write.error) === 409
  const dirty = isSubscriptionDraftChanged(initial, draft)
  const ready = dirty && validSubscriptionLimit(draft.traffic) && validSubscriptionLimit(draft.devices)
  const submit = (event: FormEvent) => { event.preventDefault(); if (ready && !stale && !write.isPending) write.mutate() }
  return { draft, setDraft, stale, ready, initialGroupNames, submit, write, close }
}

function TrafficLimit({ state: { draft, setDraft } }: { state: EditState }) {
  const { t } = useTranslation()
  const [{ scale, value }, setInput] = useState(() => trafficLimitInput(draft.traffic))
  const update = (text: string, factor: number) => {
    setInput({ scale: factor, value: text })
    const traffic = trafficLimitBytes(text, factor)
    setDraft(old => ({ ...old, traffic }))
  }
  return <div className="space-y-1 text-sm">
    <label className="sr-only" htmlFor="subscription-traffic-limit">{t('subscriptionTraffic')}</label>
    <div className="flex items-center gap-1">
      <Input id="subscription-traffic-limit" className="placeholder:text-muted-foreground" inputMode="decimal" value={value} placeholder="∞" aria-placeholder={t('unlimited')}
        aria-invalid={!validSubscriptionLimit(draft.traffic)} onChange={event => update(event.target.value, scale)} />
      <select aria-label={t('subscriptionActions.unit')} className="bg-background h-9 rounded-md border px-1" value={scale}
        onChange={event => update(value, Number(event.target.value))}>
        {trafficUnits.map(unit => <option key={unit.scale} value={unit.scale}>{t(unit.label, { amount: '' }).trim()}</option>)}
      </select>
    </div>
  </div>
}

function DeviceLimit({ item, state }: { item: Subscription; state: EditState }) {
  const { t } = useTranslation()
  const inherited = inheritedDeviceLimit(item, t('accessEditor.disabled'))
  const placeholder = t('accessEditor.inherited') + (inherited == null ? '' : ' (' + inherited + ')')
  return <Input aria-label={t('subscriptionDevices')} className="placeholder:text-muted-foreground" inputMode="numeric" pattern="[0-9]*" placeholder={placeholder}
    aria-invalid={!validSubscriptionLimit(state.draft.devices)} value={state.draft.devices}
    onChange={event => state.setDraft(old => ({ ...old, devices: event.target.value }))} />
}

function SubscriptionLimits({ item, state }: { item: Subscription; state?: EditState }) {
  const { t } = useTranslation()
  return <div className="grid gap-3 sm:grid-cols-2">
    <div className="bg-muted/50 flex min-w-0 flex-col justify-between gap-3 rounded-lg p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="text-muted-foreground">{t('subscriptionBrowse.traffic')}</span>
        <SubscriptionTrafficUsage item={item} />
      </div>
      {state && <TrafficLimit state={state} />}
    </div>
    <div className="bg-muted/50 flex min-w-0 flex-col justify-between gap-3 rounded-lg p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="text-muted-foreground">{t('subscriptionDevices')}</span>
        <SubscriptionDeviceUsage item={item} />
      </div>
      {state && <DeviceLimit item={item} state={state} />}
    </div>
  </div>
}

export function SubscriptionActivity({ item }: { item: Subscription }) {
  const { t, i18n } = useTranslation()
  const dates = [[t('subscriptionOperator.trafficAt'), item.last_traffic_at], [t('subscriptionOperator.refreshAt'), item.last_refresh_at]]
  return <dl className="space-y-1 text-xs tabular-nums">
    {dates.map(([label, value]) => <div key={label} className="flex flex-wrap gap-x-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{value ? <time dateTime={value}>{new Date(value).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' })}</time> : '—'}</dd>
    </div>)}
  </dl>
}

function UsageDetails({ item }: { item: Subscription }) {
  const { admin } = useAdmin()
  const { t } = useTranslation()
  return <div className="flex flex-wrap items-center justify-between gap-2">
    <SubscriptionActivity item={item} />
    {isOwner(admin) && <Button asChild size="sm" variant="outline">
      <Link to={'/statistics/subscription-traffic?subscription_uuid=' + encodeURIComponent(item.uuid)} target="_blank" rel="noopener noreferrer">
        {t('subscriptionOperator.serverTraffic')}
      </Link>
    </Button>}
  </div>
}

function SubscriptionOverview({ item, busy, copyLink, actions, state }: SettingsProps & { state?: EditState }) {
  const { t } = useTranslation()
  return <TabsContent value="general" forceMount className="mt-4 data-[state=inactive]:hidden">
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      {state ? <label className="block space-y-1 text-sm">{t('subscriptionOperator.note')}
        <Textarea dir="auto" rows={2} maxLength={500} value={state.draft.note}
          onChange={event => { const note = event.currentTarget.value; state.setDraft(old => ({ ...old, note })) }} />
      </label> : item.note && <p dir="auto" className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{item.note}</p>}
      <SubscriptionLimits item={item} state={state} />
      <UsageDetails item={item} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        {state ? <label className="min-w-0 flex-1 basis-52 space-y-1 text-sm">{t('subscriptionExpiry')}
          <Input type="datetime-local" value={state.draft.expiresAt} onChange={event => state.setDraft(old => ({ ...old, expiresAt: event.target.value }))} />
        </label> : <div className="text-sm">{t('subscriptionExpiry')} · {item.expire_at ? new Date(item.expire_at).toLocaleString() : '∞'}</div>}
        {copyLink}
      </div>
      {item.managed && <p className="text-muted-foreground text-sm">{t('subscriptionOperator.managedReadOnly')}</p>}
      {actions}
    </fieldset>
    {state && <EditFooter state={state} busy={busy} />}
  </TabsContent>
}

function EditFailure({ state }: { state: EditState }) {
  const { t } = useTranslation()
  if (!state.write.isError) return null
  if (state.stale) return <p role="alert" className="text-destructive text-sm">{t('subscriptionOperator.editConflict')}</p>
  const detail = safeSubscriptionDetail(state.write.error)
  return <p role="alert" className="text-destructive text-sm">{t('subscriptionOperator.editFailed')}{detail ? ': ' + detail : '.'}</p>
}

function EditFooter({ state, busy }: { state: EditState; busy: boolean }) {
  const { t } = useTranslation()
  return <div className="mt-4 space-y-3">
    <EditFailure state={state} />
    <DialogFooter className="flex-row items-center gap-2">
      <Button type="button" className="ms-auto" variant="outline" disabled={busy} onClick={state.close}>{t('cancel')}</Button>
      <Button type="submit" disabled={!state.ready || busy || state.stale}>{t('save')}</Button>
    </DialogFooter>
  </div>
}

function SubscriptionEditForm(props: SettingsProps & { version: string }) {
  const { item, version, close, busy } = props
  const state = useEditForm(item, version, close)
  return <form onSubmit={state.submit}>
    <SubscriptionOverview {...props} state={state} />
    <TabsContent value="groups" className="mt-4">
      <fieldset className="min-w-0" disabled={busy}>
        <SubscriptionGroupPicker selected={state.draft.groups} initial={state.initialGroupNames}
          onSelect={groups => state.setDraft(old => ({ ...old, groups }))} />
      </fieldset>
      <EditFooter state={state} busy={busy} />
    </TabsContent>
  </form>
}

export function SubscriptionSettings(props: SettingsProps) {
  const { t } = useTranslation()
  const { item } = props
  if (item.edit_version) return <SubscriptionEditForm {...props} version={item.edit_version} />
  return <>
    <SubscriptionOverview {...props} />
    <TabsContent value="groups" className="mt-4 text-sm">
      <p className="text-muted-foreground">{t('subscriptionOperator.groupAssignments')}</p>
      <ul className="mt-2 space-y-2">{item.group_ids.map(id => <li key={id}>#{id}</li>)}</ul>
      {!item.group_ids.length && <span>—</span>}
    </TabsContent>
  </>
}

export function SubscriptionDetails({ uuid, close, restoreFocus, renderContent }: DetailProps) {
  const heading = useRef<HTMLHeadingElement | null>(null)
  const { t } = useTranslation()
  const snapshot = useQuery({
    queryKey: [...SUBSCRIPTION_QUERY_KEY, 'details', uuid],
    queryFn: ({ signal }) => readSubscription(uuid, signal), retry: false, gcTime: 0,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const item = snapshot.isSuccess ? snapshot.data : null
  const pendingWrite = useIsMutating({ mutationKey: subscriptionEditKey(uuid) }) > 0
  return <Dialog open onOpenChange={open => { if (!open && !pendingWrite) close() }}>
    <DialogContent className="max-h-[90dvh] max-w-[calc(100%-1rem)] overflow-y-auto sm:max-w-[38rem]"
      onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus() }}
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus() }}>
      <DialogHeader>
        <DialogTitle ref={heading} tabIndex={-1} className="flex items-center gap-3">
          {t('subscriptionOperator.detailsTitle')}{item && <SubscriptionStatusBadge item={item} />}
        </DialogTitle>
        <DialogDescription className="break-all">{uuid}</DialogDescription>
      </DialogHeader>
      {snapshot.isPending && <p role="status">{t('loading')}</p>}
      {!snapshot.isPending && !item && <p role="alert">{t('subscriptionOperator.readFailed')}</p>}
      {item && renderContent(item, pendingWrite)}
    </DialogContent>
  </Dialog>
}
