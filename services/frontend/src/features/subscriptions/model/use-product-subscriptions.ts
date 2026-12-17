import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { hasPermission, useAdmin } from '@/entities/administrator'
import { useCommandCreate } from '@/shared/lib/use-command-create'
import {
  batchProductSubscriptions, createProductSubscription, deleteProductSubscriptionDevice, getProductSubscriptionDevices,
  getProductSubscriptionLink, getProductSubscriptions, getSubscriptionGroups, PRODUCT_SUBSCRIPTION_DEVICES,
  PRODUCT_SUBSCRIPTION_GROUPS, PRODUCT_SUBSCRIPTIONS, resetProductSubscriptionDevices, rotateSubscriptionAccess,
} from '../api/product-subscriptions'
import { selectionHasManagedSubscription, type PendingSubscriptionAction, type ProductSubscription, type SubscriptionBatchAction } from './product-subscriptions'

type Text = ReturnType<typeof useTranslation>['t']
const pageSize = 30

function useSubscriptionRights() {
  const { admin } = useAdmin()
  const canReadDevices = hasPermission(admin, 'hwids', 'read')
  const canManageDevices = hasPermission(admin, 'hwids', 'delete')
  const canCreate = hasPermission(admin, 'subscriptions', 'create')
  const canUpdate = hasPermission(admin, 'subscriptions', 'update')
  const canDelete = hasPermission(admin, 'subscriptions', 'delete')
  const canResetUsage = hasPermission(admin, 'subscriptions', 'reset_usage')
  const canReissue = hasPermission(admin, 'subscriptions', 'revoke_sub')
  const canBulk = canUpdate || canDelete || canResetUsage || canReissue
  return { canReadDevices, canManageDevices, canCreate, canUpdate, canDelete, canResetUsage, canReissue, canBulk }
}

function useCatalogSelection() {
  const [offset, setOffset] = useState(0)
  const [selectedUuids, setSelectedUuids] = useState<string[]>([])
  const list = useQuery({ queryKey: [...PRODUCT_SUBSCRIPTIONS, offset], queryFn: () => getProductSubscriptions(pageSize, offset) })
  return {
    list, offset, setOffset, pageSize, selectedUuids, setSelectedUuids,
    selectedHasCoreManaged: selectionHasManagedSubscription(list.data?.items, selectedUuids),
    toggleSelection: (uuid: string, checked: boolean) => {
      setSelectedUuids(previous => checked ? [...previous.filter(id => id !== uuid), uuid] : previous.filter(id => id !== uuid))
    },
    changePage: (offset: number) => { setOffset(offset); setSelectedUuids([]) },
  }
}

function useProductCreate(t: Text, canCreate: boolean, afterCreate: () => void) {
  const [creating, setCreating] = useState(false)
  const [groupId, setGroupId] = useState('')
  const [deviceLimit, setDeviceLimit] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const groups = useQuery({ queryKey: PRODUCT_SUBSCRIPTION_GROUPS, queryFn: getSubscriptionGroups, enabled: creating && canCreate })
  const create = useMutation({
    mutationFn: createProductSubscription,
    onSuccess: () => {
      toast.success(t('subscriptionCreated'))
      setCreating(false); setGroupId(''); setDeviceLimit(''); setExpiresAt('')
      afterCreate()
    },
    onError: () => toast.error(t('subscriptionRequestFailed')),
  })
  const openCreate = useCallback(() => { if (canCreate) setCreating(true) }, [canCreate])
  useCommandCreate('subscription', openCreate)
  return { creating, setCreating, groupId, setGroupId, deviceLimit, setDeviceLimit, expiresAt, setExpiresAt, groups, create, openCreate }
}

type CreateModel = ReturnType<typeof useProductCreate>

export function submitProductSubscription(event: FormEvent, model: CreateModel) {
  const { groupId, expiresAt, deviceLimit, create } = model
  event.preventDefault()
  if (!groupId) return
  const expires = expiresAt ? new Date(expiresAt).toISOString() : undefined
  create.mutate({ group_ids: [Number(groupId)], device_limit: deviceLimit ? Number(deviceLimit) : undefined, expire_at: expires })
}

function useProductDevices(canReadDevices: boolean) {
  const [deviceSubscription, setDeviceSubscription] = useState<ProductSubscription | null>(null)
  const devices = useQuery({
    queryKey: [...PRODUCT_SUBSCRIPTION_DEVICES, deviceSubscription?.uuid],
    queryFn: () => getProductSubscriptionDevices(deviceSubscription!.uuid),
    enabled: !!deviceSubscription && canReadDevices,
  })
  return { devices, deviceSubscription, setDeviceSubscription }
}

type Refresh = () => Promise<unknown>

function useSubscriptionMutations(t: Text, refresh: Refresh, clearSelection: () => void) {
  const onError = () => toast.error(t('subscriptionRequestFailed'))
  const rotate = useMutation({
    mutationFn: rotateSubscriptionAccess,
    onSuccess: () => { toast.success(t('subscriptionCodeRotated')); void refresh() }, onError,
  })
  const batch = useMutation({
    mutationFn: batchProductSubscriptions,
    onSuccess: result => {
      toast.success(t('operationSuccess', { defaultValue: 'Operation successful' }), {
        description: t('subscriptionBatchAffected', { count: result.count, defaultValue: '{{count}} subscriptions updated' }),
      })
      clearSelection()
      void refresh()
    }, onError,
  })
  return { rotate, batch }
}

function useDeviceMutations(t: Text, refresh: Refresh) {
  const onError = () => toast.error(t('subscriptionRequestFailed'))
  const deleteDevice = useMutation({
    mutationFn: deleteProductSubscriptionDevice,
    onSuccess: () => { toast.success(t('subscriptionDeviceDeleted')); void refresh() }, onError,
  })
  const resetDevices = useMutation({
    mutationFn: resetProductSubscriptionDevices,
    onSuccess: () => { toast.success(t('subscriptionDevicesReset')); void refresh() }, onError,
  })
  return { deleteDevice, resetDevices }
}

type ProductMutations = ReturnType<typeof useSubscriptionMutations> & ReturnType<typeof useDeviceMutations>

function runConfirmedOperation(pending: PendingSubscriptionAction, operations: ProductMutations) {
  switch (pending.kind) {
    case 'rotate': operations.rotate.mutate(pending.subscription); break
    case 'device-delete': operations.deleteDevice.mutate({ subscription: pending.subscription, hwid: pending.hwid }); break
    case 'devices-reset': operations.resetDevices.mutate(pending.subscription); break
    case 'batch': operations.batch.mutate({ action: pending.action, uuids: pending.uuids }); break
  }
}

function useActionConfirmation(operations: ProductMutations, selectedUuids: string[]) {
  const [pending, setPending] = useState<PendingSubscriptionAction | null>(null)
  return {
    pending, setPending,
    askBatch: (action: SubscriptionBatchAction) => setPending({ kind: 'batch', action, uuids: [...selectedUuids] }),
    confirm: () => {
      if (!pending) return
      runConfirmedOperation(pending, operations)
      setPending(null)
    },
  }
}

function useCopySubscription(t: Text) {
  const [copying, setCopying] = useState<string | null>(null)
  const failure = () => toast.error(t('subscriptionRequestFailed'))
  const copyUuid = async (uuid: string) => {
    try {
      await navigator.clipboard.writeText(uuid)
      toast.success(t('subscriptionUuidCopied'))
    } catch { failure() }
  }
  const copyLink = async (item: ProductSubscription) => {
    setCopying(item.uuid)
    try {
      const link = await getProductSubscriptionLink(item)
      await navigator.clipboard.writeText(link.url)
      toast.success(t('subscriptionLinkCopied'))
    } catch { failure() } finally { setCopying(null) }
  }
  return { copying, copyUuid, copyLink }
}

export function useProductSubscriptions() {
  const { t } = useTranslation()
  const rights = useSubscriptionRights()
  const queryClient = useQueryClient()
  const page = useCatalogSelection()
  const refresh = () => queryClient.invalidateQueries({ queryKey: PRODUCT_SUBSCRIPTIONS })
  const creating = useProductCreate(t, rights.canCreate, () => { page.setOffset(0); void refresh() })
  const devices = useProductDevices(rights.canReadDevices)
  const operations = {
    ...useSubscriptionMutations(t, refresh, () => page.setSelectedUuids([])),
    ...useDeviceMutations(t, () => queryClient.invalidateQueries({ queryKey: PRODUCT_SUBSCRIPTION_DEVICES })),
  }
  const [linkId, setLinkId] = useState<string | null>(null)
  return {
    t, rights, page, creating, devices, batchPending: operations.batch.isPending, linkId, setLinkId,
    ...useActionConfirmation(operations, page.selectedUuids), ...useCopySubscription(t),
  }
}

export type ProductSubscriptionsModel = ReturnType<typeof useProductSubscriptions>
