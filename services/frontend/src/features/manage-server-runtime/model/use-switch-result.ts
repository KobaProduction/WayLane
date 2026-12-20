import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { runtimeKeys, type ServerAssignment } from '@/entities/node'
import { readSwitch } from '../api/core-progress'

// A reloaded tab has no local mutation. Track the observed operation until its final receipt.
export function useSwitchResult(uuid: string, rows: ServerAssignment[] | undefined, local: boolean) {
  const active = rows?.find(row => row.switch)?.switch
  const [observed, setObserved] = useState<string>()
  useEffect(() => {
    if (local) setObserved(undefined)
    else if (active) setObserved(active.operation_id)
  }, [active, local, uuid])
  const result = useQuery({
    queryKey: [...runtimeKeys.operation(uuid), observed],
    enabled: !!observed && !!rows && !active && !local,
    queryFn: ({ signal }) => readSwitch(uuid, signal),
    retry: 2,
  })
  const receipt = result.data
  const failed = receipt && receipt.operation_id === observed && ['error', 'restored', 'recovery_failed'].includes(receipt.status)
  return { active, failure: failed && !local ? receipt : undefined, dismiss: () => setObserved(undefined) }
}
