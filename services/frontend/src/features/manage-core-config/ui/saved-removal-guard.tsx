import { useQueries } from '@tanstack/react-query'
import { compactIdentifier } from '@/shared/lib/compact-identifier'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { assignmentCheck } from '@/entities/core-config'
import { savedRemovalGuard, type RemovalGuard } from '../model/saved-removal'

type Saved = { id: string; revision: number }

export function useRemovalChecks(items: Saved[], canRead: boolean) {
  const snapshots = useQueries({
    queries: items.map(item => assignmentCheck(item, canRead)),
  })
  return snapshots.map(snapshot => savedRemovalGuard(canRead, snapshot.isFetching || snapshot.isPending, snapshot.isSuccess ? snapshot.data : undefined))
}

export function useSavedRemovalGuard(item: Saved | null, canRead: boolean) {
  return useRemovalChecks(item ? [item] : [], canRead)[0]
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
        <Link title={node.node_uuid} className="break-all text-primary underline" to={'/nodes/registry/' + encodeURIComponent(node.node_uuid)}>
          {node.display_name || compactIdentifier(node.node_uuid)}
        </Link>
      </li>)}</ul>
    </>}
  </section>
}
