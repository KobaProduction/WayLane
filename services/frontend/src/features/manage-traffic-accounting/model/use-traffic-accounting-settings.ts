import { useState } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { hasPermission, useAdmin } from '@/entities/administrator'
import { getTrafficAccountingQueryKey, useTrafficAccounting } from '@/entities/traffic-accounting'
import { useModifyTrafficAccounting } from '@/shared/api/generated'

function invalidateAccountingQueries(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: getTrafficAccountingQueryKey() })
  void queryClient.invalidateQueries({
    predicate: query => typeof query.queryKey[0] === 'string' && query.queryKey[0].startsWith('/api/node-registry/'),
  })
}

function useTrafficAccountingMutation(discard: () => void) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  return useModifyTrafficAccounting({
    mutation: {
      onSuccess: updated => {
        queryClient.setQueryData(getTrafficAccountingQueryKey(), updated)
        discard()
        invalidateAccountingQueries(queryClient)
        toast.success(t('settings.trafficAccounting.saveSuccess'))
      },
      onError: () => toast.error(t('settings.trafficAccounting.saveFailed')),
    },
  })
}

export function useTrafficAccountingSettings() {
  const { admin } = useAdmin()
  const query = useTrafficAccounting()
  const [draft, setDraft] = useState<boolean | null>(null)
  const discard = () => setDraft(null)
  const mutation = useTrafficAccountingMutation(discard)
  const editable = hasPermission(admin, 'settings', 'update')
  const current = query.data?.enabled
  const enabled = draft ?? current ?? false
  const dirty = current !== undefined && enabled !== current
  const canSave = editable && dirty && !query.isError && !mutation.isPending
  const save = () => {
    if (canSave) mutation.mutate({ data: { enabled } })
  }
  return { query, editable, current, enabled, dirty, canSave, pending: mutation.isPending, setDraft, discard, save }
}
