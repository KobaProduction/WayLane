import type { Proposal } from '@/entities/management-proposal'
import { $fetch } from '@/shared/api/http'

export type Decision = 'approve' | 'decline'

export function decideProposal(review: Proposal, decision: Decision) {
  return $fetch<Proposal>('/api/management-approvals/' + encodeURIComponent(review.proposal_id) + '/decision', {
    method: 'POST', retry: 0, headers: { 'X-WayLane-Approval': 'confirm' },
    body: { fingerprint: review.review_fingerprint, decision },
  })
}
