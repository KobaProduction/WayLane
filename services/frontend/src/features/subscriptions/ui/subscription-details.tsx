import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { getProductSubscription, patchProductSubscription, PRODUCT_SUBSCRIPTIONS } from '../api/product-subscriptions'
import { subscriptionStatusKey, type ProductSubscription } from '../model/product-subscriptions'
import {
  isSubscriptionDraftChanged, safeSubscriptionDetail, subscriptionEditDraft, subscriptionErrorStatus,
  subscriptionPatch, validSubscriptionLimit,
} from '../model/subscription-edit'
import { SubscriptionTrafficUsage } from './subscription-traffic-usage'
import { SubscriptionGroupPicker } from './subscription-group-picker'

type DetailProps = {
  uuid: string
  close: () => void
  restoreFocus: () => void
  renderTools: (item: ProductSubscription) => ReactNode
}

function SubscriptionStateSummary({ item }: { item: ProductSubscription }) {
  const { t } = useTranslation()
  return <dl className="grid gap-3 text-sm sm:grid-cols-2">
    <div><dt>{t('subscriptionOperator.entitlementLabel')}</dt><dd>{t('subscriptionState_' + item.entitlement)}</dd></div>
    <div><dt>{t('subscriptionOperator.technicalStatus')}</dt><dd>{t(subscriptionStatusKey(item.technical_status))}</dd></div>
  </dl>
}

function SubscriptionReadDetails({ item }: { item: ProductSubscription }) {
  const { t } = useTranslation()
  return <dl className="grid gap-3 text-sm sm:grid-cols-2">
    <div><dt>{t('subscriptionExpiry')}</dt><dd>{item.expire_at ? new Date(item.expire_at).toLocaleString() : t('unlimited')}</dd></div>
    <div><dt>{t('subscriptionDevices')}</dt><dd>{item.device_tracking ? (item.effective_device_limit || t('unlimited')) : t('accessEditor.disabled')}</dd></div>
    <div><dt>{t('subscriptionBrowse.traffic')}</dt><dd><SubscriptionTrafficUsage item={item} /></dd></div>
    <div><dt>{t('subscriptionOperator.groupAssignments')}</dt><dd>{item.group_ids.join(', ') || '—'}</dd></div>
  </dl>
}

type EditState = ReturnType<typeof useEditForm>

function subscriptionEditKey(uuid: string) {
  return [...PRODUCT_SUBSCRIPTIONS, 'edit', uuid]
}

function useEditForm(item: ProductSubscription, version: string, close: () => void) {
  const [initial] = useState(() => subscriptionEditDraft(item))
  const [pinnedVersion] = useState(version)
  const [initialGroupNames] = useState(() => Object.fromEntries((item.edit_group_options ?? []).map(group => [group.id, group.name])))
  const [draft, setDraft] = useState(initial)
  const cache = useQueryClient()
  const write = useMutation({
    mutationKey: subscriptionEditKey(item.uuid),
    mutationFn: () => patchProductSubscription(item.uuid, subscriptionPatch(pinnedVersion, initial, draft)),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: PRODUCT_SUBSCRIPTIONS }); close() },
    retry: false,
  })
  const stale = subscriptionErrorStatus(write.error) === 409
  const dirty = isSubscriptionDraftChanged(initial, draft)
  const groupsValid = draft.groups.length > 0 || !initial.groups.length
  const ready = dirty && groupsValid && validSubscriptionLimit(draft.traffic) && validSubscriptionLimit(draft.devices)
  const submit = (event: FormEvent) => { event.preventDefault(); if (ready && !stale && !write.isPending) write.mutate() }
  return { draft, setDraft, stale, ready, groupsValid, initialGroupNames, submit, write, close }
}

function SubscriptionEditableFields({ state }: { state: EditState }) {
  const { t } = useTranslation()
  const { draft, setDraft, write } = state
  return <fieldset className="space-y-3" disabled={write.isPending}>
    <SubscriptionGroupPicker selected={draft.groups} initial={state.initialGroupNames} onSelect={groups => setDraft(old => ({ ...old, groups }))} />
    <label className="block space-y-1 text-sm">{t('subscriptionExpiry')}
      <Input type="datetime-local" value={draft.expiresAt} onChange={event => setDraft(old => ({ ...old, expiresAt: event.target.value }))} />
    </label>
    <label className="block space-y-1 text-sm">{t('subscriptionOperator.trafficBytes')}
      <Input inputMode="numeric" pattern="[0-9]*" value={draft.traffic} placeholder={t('unlimited')}
        onChange={event => setDraft(old => ({ ...old, traffic: event.target.value }))} />
    </label>
    <label className="block space-y-1 text-sm">{t('subscriptionDevices')}
      <Input inputMode="numeric" pattern="[0-9]*" value={draft.devices} onChange={event => setDraft(old => ({ ...old, devices: event.target.value }))} />
      <span className="block text-muted-foreground text-xs">{t('subscriptionOperator.deviceLimitHint')}</span>
    </label>
  </fieldset>
}

function EditFailure({ state }: { state: EditState }) {
  const { t } = useTranslation()
  if (!state.write.isError) return null
  if (state.stale) return <p role="alert" className="text-destructive text-sm">{t('subscriptionOperator.editConflict')}</p>
  const detail = safeSubscriptionDetail(state.write.error)
  return <p role="alert" className="text-destructive text-sm">{t('subscriptionOperator.editFailed')}{detail ? ': ' + detail : '.'}</p>
}

function SubscriptionEditForm({ item, version, close }: { item: ProductSubscription; version: string; close: () => void }) {
  const { t } = useTranslation()
  const state = useEditForm(item, version, close)
  return <form className="space-y-3" onSubmit={state.submit}>
    <SubscriptionEditableFields state={state} />
    {!state.groupsValid && <p className="text-muted-foreground text-sm">{t('subscriptionOperator.requiredGroups')}</p>}
    <EditFailure state={state} />
    <DialogFooter>
      <Button type="button" variant="outline" disabled={state.write.isPending} onClick={close}>{t('cancel')}</Button>
      <Button type="submit" disabled={!state.ready || state.write.isPending || state.stale}>{t('save')}</Button>
    </DialogFooter>
  </form>
}

export function SubscriptionDetails({ uuid, close, restoreFocus, renderTools }: DetailProps) {
  const heading = useRef<HTMLHeadingElement | null>(null)
  const { t } = useTranslation()
  const snapshot = useQuery({
    queryKey: [...PRODUCT_SUBSCRIPTIONS, 'details', uuid],
    queryFn: ({ signal }) => getProductSubscription(uuid, signal), retry: false, gcTime: 0,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const item = snapshot.isSuccess && snapshot.data.uuid.toLowerCase() === uuid.toLowerCase() ? snapshot.data : null
  const pendingWrite = useIsMutating({ mutationKey: subscriptionEditKey(uuid) }) > 0
  return <Dialog open onOpenChange={open => { if (!open && !pendingWrite) close() }}>
    <DialogContent className="max-h-[90dvh] max-w-[calc(100%-1rem)] overflow-y-auto sm:max-w-2xl"
      onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus() }}
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus() }}>
      <DialogHeader>
        <DialogTitle ref={heading} tabIndex={-1}>{t('subscriptionOperator.detailsTitle')}</DialogTitle>
        <DialogDescription className="break-all">{uuid}</DialogDescription>
      </DialogHeader>
      {snapshot.isPending && <p role="status">{t('loading')}</p>}
      {!snapshot.isPending && !item && <p role="alert">{t('subscriptionOperator.readFailed')}</p>}
      {item && <><SubscriptionStateSummary item={item} />{renderTools(item)}</>}
      {item?.managed && <p className="text-muted-foreground text-sm">{t('subscriptionOperator.managedReadOnly')}</p>}
      {item && (item.edit_version
        ? <section className="space-y-3 border-t pt-4" aria-label={t('subscriptionOperator.editDetails')}>
            <h3 className="text-sm font-semibold">{t('subscriptionOperator.editDetails')}</h3>
            <SubscriptionEditForm key={uuid} {...{ item, version: item.edit_version, close }} />
          </section>
        : <SubscriptionReadDetails item={item} />)}
    </DialogContent>
  </Dialog>
}
