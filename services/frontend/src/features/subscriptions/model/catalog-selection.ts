import type { Subscription } from '@/entities/subscription'
import { keepVisibleRowSelection, type RowSelection } from '@/shared/lib/rowSelection'
import type { BatchAction } from '../api/catalog'

type Row = Pick<Subscription, 'uuid' | 'managed'>

export interface BatchPermissions {
  canUpdate: boolean
  canDelete: boolean
  canResetUsage: boolean
  canReissue: boolean
}

export function subscriptionSelection(rows: readonly Row[], selection: RowSelection) {
  const page = rows.map(row => row.uuid)
  const visible = keepVisibleRowSelection(selection, page)
  const uuids = Object.keys(visible)
  return {
    visible,
    uuids,
    pageSelected: !!page.length && uuids.length === page.length,
    hasManaged: rows.some(row => row.managed && visible[row.uuid]),
    togglePage: () => uuids.length === page.length ? {} : Object.fromEntries(page.map(uuid => [uuid, true])),
  }
}

export function canApplyBatch(
  action: BatchAction,
  permissions: BatchPermissions,
  hasManaged: boolean,
): boolean {
  switch (action) {
    case 'enable':
    case 'disable':
      return permissions.canUpdate && !hasManaged
    case 'reset_usage':
      return permissions.canResetUsage && !hasManaged
    case 'delete':
      return permissions.canDelete
    case 'reissue':
      return permissions.canReissue
  }
}

// A refresh can replace rows or change Core ownership while the confirmation is open.
// Never silently change which subscriptions the administrator agreed to modify.
export function canConfirmBatch(
  pending: { action: BatchAction; uuids: string[] },
  selection: ReturnType<typeof subscriptionSelection>,
  permissions: BatchPermissions,
) {
  return pending.uuids.length > 0 &&
    pending.uuids.length === selection.uuids.length &&
    pending.uuids.every(uuid => selection.visible[uuid]) &&
    canApplyBatch(pending.action, permissions, selection.hasManaged)
}
