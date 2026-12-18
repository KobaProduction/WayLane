import { useRef, useState } from 'react'
import { readProposal, type Proposal } from '@/entities/management-proposal'
import { decideProposal, type Decision } from '../api/decision'

type DecisionStatus = 'idle' | 'sending' | 'reading' | 'unknown' | 'settled'

async function reconcileReceipt(id: string, setReceipt: (value: Proposal) => void, setStatus: (value: DecisionStatus) => void) {
  setStatus('reading')
  try {
    const current = await readProposal(id)
    setReceipt(current)
    setStatus(current.state === 'pending' ? 'unknown' : 'settled')
  } catch { setStatus('unknown') }
}

export function useProposalDecision(initial: Proposal) {
  const [receipt, setReceipt] = useState(initial)
  const [status, setStatus] = useState<DecisionStatus>('idle')
  const attempted = useRef(false)
  const updateReceipt = () => reconcileReceipt(initial.proposal_id, setReceipt, setStatus)
  const submit = async (choice: Decision) => {
    if (attempted.current) return
    attempted.current = true
    setStatus('sending')
    try {
      setReceipt(await decideProposal(initial, choice))
      setStatus('settled')
    } catch { await updateReceipt() }
  }
  return { receipt, status, submit, updateReceipt }
}
