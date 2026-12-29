import { coreConfigurationListUrl } from '@/entities/core-config'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { useAdmin } from '@/entities/administrator'
import { Button } from '@/shared/ui/button'
import { CompactIdentifier } from '@/shared/ui/compact-identifier'
import { listProposals, useReviewCapability, type ProposalCapacity } from '@/entities/management-proposal'
import { ProposalCard } from '@/features/review-management-proposal'

function CapacityDetails({ capacity }: { capacity: ProposalCapacity[] }) {
  const { t } = useTranslation()
  const [first] = capacity
  if (!first) return null
  return <details className="space-y-2 rounded border p-3 text-sm">
    <summary className="cursor-pointer font-medium">{t('managementReview.capacityTitle')}</summary>
    <p className="text-muted-foreground">{t('managementReview.capacityNote', { actorLimit: first.actor_retained_limit })}</p>
    <ul className="space-y-1">
      {capacity.map(row => <li key={row.config_id} className="break-all">
        <CompactIdentifier value={row.config_id} />{' '}{t('managementReview.capacityCounts', {
          active: row.active, activeLimit: row.active_limit, retained: row.retained, retainedLimit: row.retained_limit,
        })}
      </li>)}
    </ul>
  </details>
}

function OwnerReviews() {
  const { t } = useTranslation()
  const query = useQuery({ queryKey: ['management-approvals'], queryFn: ({ signal }) => listProposals(signal), retry: false })
  return <main className="space-y-4 p-4">
    <Link className="text-sm underline" to={coreConfigurationListUrl()}>{t('managementReview.back')}</Link>
    <h1 className="text-2xl font-semibold">{t('managementReview.title')}</h1>
    <p className="text-sm text-muted-foreground">{t('managementReview.scope')}</p>
    <Button size="sm" variant="outline" onClick={() => void query.refetch()}>{t('managementReview.refresh')}</Button>
    {query.isLoading && <p role="status">{t('managementReview.loading')}</p>}
    {query.isError && <p role="alert">{t('managementReview.loadError')}</p>}
    {!query.isError && query.data?.items.length === 0 && <p>{t('managementReview.empty')}</p>}
    {!query.isError && query.data?.capacity && <CapacityDetails capacity={query.data.capacity} />}
    {!query.isError && query.data?.items.map(proposal =>
      <ProposalCard key={proposal.proposal_id} proposal={proposal} />)}
  </main>
}

export function ManagementProposalQueue() {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const owner = admin?.role?.is_owner === true
  const capability = useReviewCapability(owner)
  if (!owner) return <p className="p-4">{t('managementReview.ownerOnly')}</p>
  if (capability.isPending) return <p role="status">{t('managementReview.loading')}</p>
  if (capability.isError) return <p role="alert">{t('managementReview.loadError')}</p>
  if (!capability.data.proposal_review) return <p>{t('managementReview.disabled')}</p>
  return <OwnerReviews />
}
