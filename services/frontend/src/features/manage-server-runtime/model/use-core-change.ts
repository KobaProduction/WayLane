import { assignmentKey, runtimeKeys } from '@/entities/node'
import { releaseKeys } from '@/entities/core-release'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { failureNotice } from '../api/core-change-error'
import type { Progress as Report, Stage } from '../api/core-progress'

type Progress<CoreRequest> = { notice?: string; change: CoreRequest; stages: Stage[]; status: 'pending' | 'error' }
type Run<T> = (request: T, report: Report) => Promise<void>

function useChangeMutation<CoreRequest>(uuid: string, changeCore: Run<CoreRequest>) {
  const client = useQueryClient()
  const key = runtimeKeys.change(uuid)
  return useMutation({
    mutationKey: key, retry: false,
    mutationFn: (change: CoreRequest) => changeCore(change, stage => {
      client.setQueryData<Progress<CoreRequest>>(key, old => ({ change, status: 'pending', stages: [...new Set([...(old?.stages ?? []), stage])] }))
    }),
    onSettled: async (_, error) => {
      await client.invalidateQueries({ queryKey: assignmentKey })
      await client.invalidateQueries({ queryKey: releaseKeys.node(uuid) })
      client.setQueryData<Progress<CoreRequest> | null>(key, old => old && error ? {
        ...old, status: 'error', notice: failureNotice(error, old.stages[old.stages.length - 1]),
      } : null)
    },
  })
}

export function useCoreChange<CoreRequest>(uuid: string, run: Run<CoreRequest>) {
  const operation = useChangeMutation(uuid, run)
  const client = useQueryClient()
  const key = runtimeKeys.change(uuid)
  const { data: progress } = useQuery<Progress<CoreRequest> | null>({ queryKey: key, queryFn: () => null, enabled: false, gcTime: 900000 })
  const dismiss = () => client.setQueryData(key, null)
  const submit = (change: CoreRequest) => {
    if (client.isMutating({ mutationKey: key }) || client.isMutating({ mutationKey: runtimeKeys.power(uuid) })) return
    dismiss()
    client.setQueryData(runtimeKeys.progress(uuid), null)
    operation.mutate(change)
  }
  return { progress, submit, dismiss }
}
