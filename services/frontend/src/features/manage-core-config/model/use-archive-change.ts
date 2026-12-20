import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { archiveUrl, invalidateConfigurations, type ArchiveTarget } from '@/entities/core-config'
import { $fetch } from '@/shared/api/http'

export function useArchiveChange(archived: boolean) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  return useMutation({
    mutationFn: (item: ArchiveTarget) => $fetch(archiveUrl(item), { method: 'PUT', body: { archived }, retry: 0 }),
    onSuccess: async (_, item) => {
      toast.success(t(archived ? 'vpnLibrary.archived' : 'vpnLibrary.restored', { name: item.name }))
      await invalidateConfigurations(cache)
    },
    onError: error => {
      const linked = (error as { data?: { detail?: string } }).data?.detail === 'linked'
      toast.error(t(linked ? 'vpnLibrary.hasUsers' : 'vpnLibrary.archiveFailed'))
    },
  })
}
