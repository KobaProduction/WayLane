import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { runCommand, type Command } from '../api/core-command'

export function useRuntimeCommand() {
  const client = useQueryClient()
  const { t } = useTranslation()
  return useMutation({
    mutationFn: (command: Command) => runCommand(command),
    retry: false,
    onSettled: () => client.invalidateQueries({ queryKey: ['/api/cores/server-assignments'] }),
    onSuccess: (_, command) => toast.success(t(command.target.engine === 'blazecore' && command.operation !== 'restart'
      ? 'serverCore.queued' : 'runtime.' + command.operation + 'Done')),
    onError: () => toast.error(t('runtime.failed')),
  })
}
