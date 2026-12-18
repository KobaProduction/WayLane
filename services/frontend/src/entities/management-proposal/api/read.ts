import { $fetch } from '@/shared/api/http'

type State = 'pending' | 'applied' | 'declined' | 'expired' | 'stale'
type Grace = { mode: 'default' | 'explicit'; seconds: number }
export type Proposal = {
  proposal_id: string; config_id: string; expected_revision: number; actor_tag: string
  review_fingerprint: string; expires_at_unix: number; state: State
  current: Grace; proposed: Grace; applied_revision: number | null
}

export type ProposalCapacity = {
  config_id: string; active: number; active_limit: number; retained: number; retained_limit: number
  actor_retained_limit: number
}

const path = '/api/management-approvals'

export function listProposals(signal: AbortSignal) {
  return $fetch<{ items: Proposal[]; capacity?: ProposalCapacity[] }>(path, { signal, retry: 0 })
}
export function readProposal(id: string) {
  return $fetch<Proposal>(path + '/' + encodeURIComponent(id), { retry: 0 })
}
