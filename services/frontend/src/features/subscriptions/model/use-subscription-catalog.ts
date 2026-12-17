import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { Subscription } from '@/entities/subscription'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'
import type { RowSelection } from '@/shared/lib/rowSelection'
import {
  createSubscription, deleteSubscriptionDevice, listSubscriptionDevices, listSubscriptionGroups,
  listSubscriptions, readSubscriptionLink, resetSubscriptionDevices, rotateSubscriptionAccess, updateSubscriptionsInBulk,
  type BatchAction,
} from '../api/catalog'
import { canApplyBatch, canConfirmBatch, subscriptionSelection } from './catalog-selection'

type PendingAction =
  | { kind: 'rotate'; subscription: Subscription }
  | { kind: 'device-delete'; subscription: Subscription; hwid: string }
  | { kind: 'devices-reset'; subscription: Subscription }
  | { kind: 'batch'; action: BatchAction; uuids: string[] }
  | null

const pageSize = 30

type SetPending = Dispatch<SetStateAction<PendingAction>>

function useCatalogPermissions() {
  const { admin } = useAdmin()
  const canReadDevices = hasPermission(admin, 'hwids', 'read')
  const canManageDevices = hasPermission(admin, 'hwids', 'delete')
  const canCreate = hasPermission(admin, 'subscriptions', 'create')
  const canUpdate = hasPermission(admin, 'subscriptions', 'update')
  const canDelete = hasPermission(admin, 'subscriptions', 'delete')
  const canResetUsage = hasPermission(admin, 'subscriptions', 'reset_usage')
  const canReissue = hasPermission(admin, 'subscriptions', 'revoke_sub')
  const canBulk = canUpdate || canDelete || canResetUsage || canReissue
  return { canReadDevices, canManageDevices, canCreate, canUpdate, canBulk, batch: { canUpdate, canDelete, canResetUsage, canReissue } }
}

function updateSelected(previous: RowSelection, uuid: string, checked: boolean) {
  const next = { ...previous }
  if (checked) next[uuid] = true
  else delete next[uuid]
  return next
}

function useCatalogPaging() {
  const [offset, setOffset] = useState(0)
  const [selection, setSelection] = useState<RowSelection>({})
  const list = useQuery({
    queryKey: ['waylane-product-subscriptions', offset],
    queryFn: () => listSubscriptions(pageSize, offset),
  })
  const selected = subscriptionSelection(list.data?.items ?? [], selection)
  if (list.data && selected.visible !== selection) setSelection(selected.visible)

  const changePage = (nextOffset: number) => {
    setOffset(nextOffset)
    setSelection({})
  }
  const toggleSelection = (uuid: string, checked: boolean) => setSelection(previous => updateSelected(previous, uuid, checked))
  return { list, offset, changePage, selected, clearSelection: () => setSelection({}),
    togglePage: () => setSelection(selected.togglePage()), toggleSelection }
}

function useCatalogFeedback() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['waylane-product-subscriptions'] })
  const refreshDevices = () => queryClient.invalidateQueries({ queryKey: ['waylane-product-subscription-devices'] })
  const failure = () => toast.error(t('subscriptionRequestFailed'))
  const success = (key: string) => toast.success(t(key))
  const batchSuccess = (count: number) => toast.success(t('operationSuccess', { defaultValue: 'Operation successful' }), {
    description: t('subscriptionBatchAffected', { count, defaultValue: '{{count}} subscriptions updated' }),
  })
  return { refresh, refreshDevices, failure, success, batchSuccess }
}

type Feedback = ReturnType<typeof useCatalogFeedback>
type Paging = ReturnType<typeof useCatalogPaging>
type Permissions = ReturnType<typeof useCatalogPermissions>

function useCreationForm() {
  const [creating, setCreating] = useState(false)
  const [groupId, setGroupId] = useState('')
  const [deviceLimit, setDeviceLimit] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  function reset() {
    setCreating(false)
    setGroupId('')
    setDeviceLimit('')
    setExpiresAt('')
  }
  function payload() {
    return {
      group_ids: [Number(groupId)],
      device_limit: deviceLimit ? Number(deviceLimit) : undefined,
      expire_at: expiresAt ? new Date(expiresAt).toISOString() : undefined,
    }
  }
  return { creating, setCreating, groupId, setGroupId, deviceLimit, setDeviceLimit, expiresAt, setExpiresAt, reset, payload }
}

function useCreation(canCreate: boolean, paging: Paging, feedback: Feedback) {
  const { reset, payload, ...form } = useCreationForm()
  const { setCreating, creating } = form
  const groups = useQuery({ queryKey: ['waylane-subscription-groups'], queryFn: listSubscriptionGroups, enabled: creating && canCreate })
  const create = useMutation({
    mutationFn: createSubscription,
    onSuccess: () => { feedback.success('subscriptionCreated'); reset(); paging.changePage(0); void feedback.refresh() },
    onError: feedback.failure,
  })
  const openCreate = useCallback(() => { if (canCreate) setCreating(true) }, [canCreate, setCreating])
  const submitCreate = (event: FormEvent) => {
    event.preventDefault()
    if (form.groupId) create.mutate(payload())
  }
  return { openCreate, creation: { ...form, groups, submitCreate, isPending: create.isPending } }
}

function useDeviceMutations(feedback: Feedback) {
  const afterChange = (key: string) => { feedback.success(key); void feedback.refreshDevices() }
  const deleteDevice = useMutation({
    mutationFn: ({ subscription, hwid }: { subscription: Subscription; hwid: string }) =>
      deleteSubscriptionDevice(subscription.uuid, hwid),
    onSuccess: () => afterChange('subscriptionDeviceDeleted'), onError: feedback.failure,
  })
  const resetDevices = useMutation({
    mutationFn: (subscription: Subscription) => resetSubscriptionDevices(subscription.uuid),
    onSuccess: () => afterChange('subscriptionDevicesReset'), onError: feedback.failure,
  })
  return { deleteDevice, resetDevices }
}

function useDeviceManager(permissions: Permissions, feedback: Feedback, setPending: SetPending) {
  const [deviceSubscription, setDeviceSubscription] = useState<Subscription | null>(null)
  const { canReadDevices, canManageDevices } = permissions
  const devices = useQuery({
    queryKey: ['waylane-product-subscription-devices', deviceSubscription?.uuid],
    queryFn: () => listSubscriptionDevices(deviceSubscription!.uuid),
    enabled: !!deviceSubscription && canReadDevices,
  })
  return {
    ...useDeviceMutations(feedback),
    deviceManager: { deviceSubscription, setDeviceSubscription, devices, canManageDevices, setPending },
  }
}

function useBatch(permissions: Permissions, paging: Paging, feedback: Feedback, setPending: SetPending) {
  const { selected, clearSelection, togglePage, toggleSelection } = paging
  const batch = useMutation({
    mutationFn: ({ action, uuids }: { action: BatchAction; uuids: string[] }) => updateSubscriptionsInBulk(action, uuids),
    onSuccess: result => { feedback.batchSuccess(result.count); clearSelection(); void feedback.refresh() },
    onError: feedback.failure,
  })
  const allowed = (action: BatchAction) => canApplyBatch(action, permissions.batch, selected.hasManaged)
  const requestBatch = (action: BatchAction) => {
    if (selected.uuids.length && allowed(action)) setPending({ kind: 'batch', action, uuids: selected.uuids })
  }
  const applyBatch = (item: Extract<PendingAction, { kind: 'batch' }>) => {
    if (canConfirmBatch(item, selected, permissions.batch)) batch.mutate({ action: item.action, uuids: item.uuids })
    else feedback.failure()
  }
  return { applyBatch, bulk: { canBulk: permissions.canBulk, selected, allowed, requestBatch, isPending: batch.isPending, togglePage, toggleSelection } }
}

function useClipboardActions(feedback: Feedback) {
  const [copying, setCopying] = useState<string | null>(null)
  const copyLink = async (item: Subscription) => {
    setCopying(item.uuid)
    try {
      const link = await readSubscriptionLink(item.uuid)
      await navigator.clipboard.writeText(link.url)
      feedback.success('subscriptionLinkCopied')
    } catch { feedback.failure() }
    finally { setCopying(null) }
  }
  const copyUuid = async (uuid: string) => {
    try { await navigator.clipboard.writeText(uuid); feedback.success('subscriptionUuidCopied') }
    catch { feedback.failure() }
  }
  return { copyLink, copyUuid, copying }
}

function useRotation(feedback: Feedback) {
  return useMutation({
    mutationFn: (item: Subscription) => rotateSubscriptionAccess(item.uuid),
    onSuccess: () => { feedback.success('subscriptionCodeRotated'); void feedback.refresh() },
    onError: feedback.failure,
  })
}

function usePendingConfirmation() {
  const [pending, setPending] = useState<PendingAction>(null)
  return { pending, setPending }
}

function confirmPending(
  { pending, setPending }: ReturnType<typeof usePendingConfirmation>, rotate: ReturnType<typeof useRotation>,
  manager: ReturnType<typeof useDeviceManager>, batch: ReturnType<typeof useBatch>,
) {
  if (!pending) return
  if (pending.kind === 'rotate') rotate.mutate(pending.subscription)
  else if (pending.kind === 'device-delete') manager.deleteDevice.mutate({ subscription: pending.subscription, hwid: pending.hwid })
  else if (pending.kind === 'devices-reset') manager.resetDevices.mutate(pending.subscription)
  else batch.applyBatch(pending)
  setPending(null)
}

export function useSubscriptionCatalog() {
  const permissions = useCatalogPermissions()
  const paging = useCatalogPaging()
  const feedback = useCatalogFeedback()
  const confirmationState = usePendingConfirmation()
  const { setPending } = confirmationState
  const creation = useCreation(permissions.canCreate, paging, feedback)
  const manager = useDeviceManager(permissions, feedback, setPending)
  const batch = useBatch(permissions, paging, feedback, setPending)
  const rotate = useRotation(feedback)
  const clipboard = useClipboardActions(feedback)
  const { canCreate, canReadDevices, canUpdate } = permissions
  return {
    list: paging.list, offset: paging.offset, pageSize, changePage: paging.changePage, canCreate, ...creation, bulk: batch.bulk,
    actions: { canReadDevices, canUpdate, setDeviceSubscription: manager.deviceManager.setDeviceSubscription, setPending, ...clipboard },
    deviceManager: manager.deviceManager,
    confirmation: { ...confirmationState, confirm: () => confirmPending(confirmationState, rotate, manager, batch) },
  }
}

export type SubscriptionCatalogModel = ReturnType<typeof useSubscriptionCatalog>
