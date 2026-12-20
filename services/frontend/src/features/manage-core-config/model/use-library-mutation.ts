import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { invalidateConfigurations, type ConfigurationOption } from '@/entities/core-config'
import { submitLibraryAction, type LibraryAction } from './library-actions'

export type LibraryDialogProps = {
  action: LibraryAction
  close: () => void
  complete: (failed: ConfigurationOption[]) => void
  canReadNodes: boolean
}

export function useLibraryMutation({ action, complete }: LibraryDialogProps) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const removing = action.kind === 'delete'
  return useMutation({
    mutationFn: (name: string) => submitLibraryAction(action, name),
    onSuccess: async failed => {
      if (!failed.length) toast.success(t(removing ? 'vpnLibrary.removed' : 'coreConfigurations.saved'))
      complete(failed)
      await invalidateConfigurations(cache)
    },
    onError: () => toast.error(t(removing ? 'vpnLibrary.removeFailed' : 'coreConfigurations.writeFailed')),
  })
}
