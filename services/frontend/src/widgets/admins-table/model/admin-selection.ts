import { getAdminStatus, isOwner, type AdminDetails } from '@/entities/administrator'

export type AdminBulkAction = 'delete' | 'reset' | 'disable' | 'enable'

export type AdminBulkIntent = { action: AdminBulkAction; ids: number[] }

type PickedAdmin = AdminDetails & { id: number }

function eligibleAdmin(row: AdminDetails, username: string | undefined, selected: Set<number>): row is PickedAdmin {
  return typeof row.id === 'number' && selected.has(row.id) && !isOwner(row) && row.username !== username
}

export function adminSelectedIds(page: AdminDetails[], ids: number[], username: string | undefined): Record<AdminBulkAction, number[]> {
  const selected = new Set(ids)
  const rows = page.filter(row => eligibleAdmin(row, username, selected))
  const all = rows.map(row => row.id)
  return {
    delete: all,
    reset: all,
    enable: rows.filter(row => getAdminStatus(row) === 'disabled').map(row => row.id),
    disable: rows.filter(row => getAdminStatus(row) !== 'disabled').map(row => row.id),
  }
}
