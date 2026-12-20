import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { configurationVisibilityQuery, invalidateConfigurations, setHostVisibility } from '@/entities/core-config'
import type { CoreDocumentIdentity } from './core-document-identity'

export function useConfigurationVisibility({ engine, documentId }: CoreDocumentIdentity) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const query = configurationVisibilityQuery(engine, documentId)
  const options = useQuery(query)
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => setHostVisibility(engine, documentId, enabled),
    onSuccess: async (_, enabled) => {
      await cache.cancelQueries({ queryKey: query.queryKey })
      cache.setQueryData(query.queryKey, value => value && !value.archived ? { ...value, show_in_hosts: enabled } : value)
      void invalidateConfigurations(cache, 'visibility')
    },
    onError: () => {
      toast.error(t('vpnLibrary.visibilityError'))
      void options.refetch()
    },
  })
  return { options, toggle }
}
