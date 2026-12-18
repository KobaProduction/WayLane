import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { getProductSubscription, patchProductSubscription, PRODUCT_SUBSCRIPTIONS } from '../api/product-subscriptions'
import { GROUP_MEMBERSHIPS } from '../api/group-memberships'
import { groupMembershipChange } from '../model/group-membership'
import { subscriptionErrorStatus } from '../model/subscription-edit'
import type { ProductSubscription } from '../model/product-subscriptions'

type Review = { uuid: string; assign: boolean; group: { id: number; name: string; is_disabled?: boolean }; close: () => void; restoreFocus: () => void }

function MembershipDecision({ item, group, uuid, assign, close }: Review & { item: ProductSubscription }) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const [change] = useState(() => groupMembershipChange(item, uuid, group.id, assign))
  const write = useMutation({
    mutationFn: (patch: NonNullable<typeof change>) => patchProductSubscription(uuid, patch), retry: false,
    onSuccess: () => {
      for (const queryKey of [GROUP_MEMBERSHIPS, PRODUCT_SUBSCRIPTIONS, ['/api/groups'], [`/api/group/${group.id}`]]) {
        void cache.invalidateQueries({ queryKey })
      }
      toast.success(t('groupCatalog.membershipSaved')); close()
    },
  })
  const valid = !!change && !!groupMembershipChange(item, uuid, group.id, assign) && !(assign && group.is_disabled)
  const conflict = subscriptionErrorStatus(write.error) === 409
  return <>
    {!valid && <p role="status">{t(!assign && item.group_ids.length === 1 && item.group_ids[0] === group.id
      ? 'groupCatalog.lastGroup' : 'groupCatalog.notEditable')}</p>}
    {write.isError && <p role="alert">{t(conflict ? 'subscriptionOperator.editConflict' : 'subscriptionRequestFailed')}</p>}
    <DialogFooter><Button variant="outline" type="button" onClick={close} disabled={write.isPending}>{t('cancel')}</Button>
      {valid && <Button type="button" disabled={write.isPending || conflict} onClick={() => write.mutate(change)}>
        {t(assign ? 'groupCatalog.assign' : 'groupCatalog.detach')}
      </Button>}
    </DialogFooter>
  </>
}

export function GroupMembershipReview(props: Review) {
  const { t } = useTranslation()
  const snapshot = useQuery({
    queryKey: [...PRODUCT_SUBSCRIPTIONS, 'group-membership-review', props.uuid],
    queryFn: ({ signal }) => getProductSubscription(props.uuid, signal), gcTime: 0, retry: false,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const item = snapshot.isSuccess && snapshot.data.uuid === props.uuid ? snapshot.data : null
  return <Dialog open onOpenChange={open => { if (!open) props.close() }}>
    <DialogContent onCloseAutoFocus={event => { event.preventDefault(); props.restoreFocus() }}><DialogHeader>
      <DialogTitle>{t('groupCatalog.reviewMembership')}</DialogTitle>
      <DialogDescription className="break-all">{props.group.name} · <bdi>{props.uuid}</bdi></DialogDescription>
    </DialogHeader>
    {snapshot.isPending && <p role="status">{t('loading')}</p>}
    {!snapshot.isPending && !item && <p role="alert">{t('subscriptionOperator.readFailed')}</p>}
    {item && <MembershipDecision item={item} {...props} />}
    </DialogContent>
  </Dialog>
}
