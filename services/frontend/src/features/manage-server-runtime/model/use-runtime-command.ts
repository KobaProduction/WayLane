import { assignmentKey, runtimeKeys } from '@/entities/node'
import { releaseKeys } from '@/entities/core-release'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { runCommand, type Command } from '../api/core-command'
import { blazeInstallFailure } from './blaze-install'

export function useRuntimeCommand(uuid?: string, notify = true) {
  const client = useQueryClient()
  const { t } = useTranslation()
  return useMutation({
    mutationKey: runtimeKeys.power(uuid),
    mutationFn: (command: Command) => runCommand(command),
    retry: false,
    onSettled: () => client.invalidateQueries({ queryKey: assignmentKey }),
    onSuccess: (_, command) => notify && toast.success(t(command.target.engine === 'blazecore' && command.operation === 'install'
      ? 'serverCore.queued' : 'runtime.' + command.operation + 'Done')),
    onError: (error, command) => {
      const blaze = command.operation === 'install' && command.target.engine === 'blazecore'
      const message = blaze ? blazeInstallFailure(error) : 'runtime.failed'
      if (message === 'nodes.blazecore.releaseCatalogStale') {
        void client.invalidateQueries({ queryKey: releaseKeys.catalog(command.uuid, 'blazecore') })
      }
      if (notify) toast.error(t(message))
    },
  })
}
