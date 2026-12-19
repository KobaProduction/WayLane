import { coreConfigurationListUrl } from '@/entities/core-config'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { $fetch } from '@/shared/api/http'
import { savedRemovalGuard, type RemovalGuard, type SavedAssignments } from '../model/saved-removal'

export function useSavedRemovalGuard(item: { id: string; revision: number } | null, canRead: boolean) {
  const snapshot = useQuery({
    queryKey: ['saved-core-deletion', item?.id, item?.revision], enabled: !!item && canRead,
    queryFn: ({ signal }) => $fetch<SavedAssignments>(`/api/core-configurations/blazecore/${item!.id}/assignments`, { signal }),
    gcTime: 0, retry: false, refetchOnWindowFocus: true,
  })
  return savedRemovalGuard(canRead, snapshot.isFetching || snapshot.isPending, snapshot.isSuccess ? snapshot.data : undefined)
}

const labels = {
  forbidden: 'removalRequiresNodeRead', loading: 'removalCheck', unavailable: 'removalCheckFailed',
  assigned: 'removalAssigned', unassigned: 'removalUnassigned',
}

export function SavedRemovalStatus({ guard }: { guard: RemovalGuard }) {
  const { t } = useTranslation()
  return <section aria-live="polite" className="space-y-2 text-sm">
    <p>{t('nodes.infrastructure.' + labels[guard.state])}</p>
    {guard.state === 'assigned' && <>
      <ul className="list-inside list-disc">{guard.nodes.map(node => <li key={node.node_uuid}>
        <Link className="break-all text-primary underline" to={'/nodes/registry/' + encodeURIComponent(node.node_uuid)}>
          {node.display_name} ({node.node_uuid})
        </Link>
      </li>)}</ul>
      <Link to={coreConfigurationListUrl('blazecore')} className="text-primary underline">{t('nodes.infrastructure.configurations')}</Link>
    </>}
  </section>
}
