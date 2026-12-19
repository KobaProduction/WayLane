import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RotateCcw, PowerOff } from 'lucide-react'
import { NODE_CORES, type ServerAssignment, type NodeRegistration, confirmedRunning } from '@/entities/node'
import { hasPermission, useAdmin } from '@/entities/administrator'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { DropdownMenuItem } from '@/shared/ui/dropdown-menu'
import { useRuntimeCommand } from '../model/use-runtime-command'

type Action = 'restart' | 'reset'
type Props = { node: NodeRegistration; row?: ServerAssignment; menu?: boolean }
type Confirm = { action: Action | 'install'; name: string; cancel: () => void; submit: () => void; disabled: boolean }

export function RuntimeConfirmation({ action, name, cancel, submit, disabled }: Confirm) {
  const { t } = useTranslation()
  return <AlertDialog open onOpenChange={open => { if (!open) cancel() }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{t('runtime.' + action)}</AlertDialogTitle>
        <AlertDialogDescription>{t('runtime.confirm_' + action, { name })}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={disabled} onClick={submit}>{t('runtime.' + action)}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

export function RuntimeActions({ node, row, menu }: Props) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const command = useRuntimeCommand()
  const [dialog, setDialog] = useState<{ action: Action; generation: number }>()
  const canManage = hasPermission(admin, 'nodes', 'update_core') && hasPermission(admin, 'cores', 'read')
  const locked = !row || !node.capabilities.includes('core.runtime.v1') || command.isPending
  const disabled = (action: Action) => locked || (action === 'restart' && !confirmedRunning(row))
  const choose = (action: Action) => row && setDialog({ action, generation: row.generation })
  if (!canManage) return null
  return <>
    {(['restart', 'reset'] as const).map(action => {
      const Icon = action === 'restart' ? RotateCcw : PowerOff
      const label = <><Icon className="size-4" />{t('runtime.' + action)}</>
      return menu ? <DropdownMenuItem key={action} disabled={disabled(action)} onSelect={event => { event.preventDefault(); choose(action) }}>{label}</DropdownMenuItem>
        : <Button key={action} size="sm" variant="outline" disabled={disabled(action)} onClick={() => choose(action)}>{label}</Button>
    })}
    {dialog && row && <RuntimeConfirmation action={dialog.action} disabled={disabled(dialog.action) || dialog.generation !== row.generation}
      name={node.display_name + ' · ' + NODE_CORES.find(core => core.id === row.engine)?.name}
      cancel={() => setDialog(undefined)} submit={() => command.mutate({ uuid: node.node_uuid, operation: dialog.action,
        target: { engine: row.engine, expected_generation: dialog.generation } })} />}
  </>
}
