import { hasPermission, type AdminDetails } from '@/entities/administrator'

export function savedCatalogPermissions(admin: AdminDetails | null | undefined) {
  const canCreate = hasPermission(admin, 'cores', 'create')
  const canReadNodes = hasPermission(admin, 'nodes', 'read')
  const canReadHosts = hasPermission(admin, 'hosts', 'read')
  const canRead = hasPermission(admin, 'cores', 'read')
  const canEdit = canRead && hasPermission(admin, 'cores', 'update')
  const canCopy = canCreate && canRead
  const canDelete = hasPermission(admin, 'cores', 'delete')
  const canCapture = canCreate && canReadNodes

  return { canCreate, canRead, canReadNodes, canReadHosts, canEdit, canCopy, canDelete, canCapture }
}
