import { useTranslation } from 'react-i18next'
import { expandedCoreLabel } from './review-labels'
import { Button } from '@/shared/ui/button'
import { compactIdentifier } from '@/shared/lib/compact-identifier'
import type { Proposal } from '@/entities/management-proposal'
import { useProposalDecision } from '../model/use-proposal-decision'

const outcomes = {
  pending: 'managementReview.pending',
  applied: 'managementReview.applied',
  declined: 'managementReview.declined',
  stale: 'managementReview.stale',
  expired: 'managementReview.expired',
}

export function ProposalCard({ proposal }: { proposal: Proposal }) {
  const { t, i18n } = useTranslation()
  const { receipt, status, submit, updateReceipt } = useProposalDecision(proposal)
  const current = status === 'idle' ? proposal : receipt
  const canDecide = current.state === 'pending' && status === 'idle'
  return <article aria-label={t('managementReview.proposal', { id: current.proposal_id })} className="space-y-2 rounded border p-3">
    <h2 className="font-semibold">{t('managementReview.grace')}</h2>
    <p className="break-all text-sm" title={current.config_id}>{t('managementReview.config', { id: compactIdentifier(current.config_id), revision: current.expected_revision })}</p>
    <p className="text-sm">{expandedCoreLabel(t, i18n.language, current.current)} → {expandedCoreLabel(t, i18n.language, current.proposed)}</p>
    <details className="text-xs"><summary>{t('managementReview.ids')}</summary>
      <p className="break-all">{t('managementReview.agent', { id: current.actor_tag })}</p><p className="break-all">{t('managementReview.fingerprint', { value: current.review_fingerprint })}</p>
      <p>{t('managementReview.expiry', { date: new Date(current.expires_at_unix * 1000).toLocaleString(i18n.language) })}</p>
    </details>
    <p role="status" className="text-sm">{t(outcomes[current.state])}
      {current.applied_revision !== null && ' · ' + t('managementReview.revision', { revision: current.applied_revision })}</p>
    {canDecide && <div className="flex flex-wrap gap-2">
      <Button type="button" onClick={() => void submit('approve')}>{t('managementReview.approve')}</Button>
      <Button type="button" variant="outline" onClick={() => void submit('decline')}>{t('managementReview.decline')}</Button>
    </div>}
    {status === 'sending' && <p role="status">{t('managementReview.sending')}</p>}
    {status === 'reading' && <p role="status">{t('managementReview.reading')}</p>}
    {status === 'unknown' && <div><p role="alert">{t('managementReview.unknown')}</p>
      <Button size="sm" variant="outline" onClick={() => void updateReceipt()}>{t('managementReview.receipt')}</Button></div>}
  </article>
}
