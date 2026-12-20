import { useIsMutating, useQueryClient } from '@tanstack/react-query'
import { runtimeKeys } from '@/entities/node'
import { useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Power, PowerOff, RotateCcw } from 'lucide-react'
import { NODE_CORES, type ServerAssignment, type NodeRegistration, confirmedDisabled, confirmedRunning } from '@/entities/node'
import { hasPermission, useAdmin } from '@/entities/administrator'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { DropdownMenuItem } from '@/shared/ui/dropdown-menu'
import { useRuntimeCommand } from '../model/use-runtime-command'

import type { PowerAction as Action } from '../api/core-command'
import { usePowerStatus } from './power-status'
type Props = { node: NodeRegistration; row?: ServerAssignment; menu?: boolean; enableUrl?: string; blocked?: boolean }
type Confirm = { action: Action | 'install'; name: string; warning?: string; cancel: () => void; submit: () => void; disabled: boolean }

export function RuntimeConfirmation({ action, name, warning, cancel, submit, disabled }: Confirm) {
  const { t } = useTranslation()
  return <AlertDialog open onOpenChange={open => { if (!open) cancel() }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{t('runtime.' + action)}</AlertDialogTitle>
        <AlertDialogDescription>{t('runtime.confirm_' + action, { name })}</AlertDialogDescription>
        {warning && <p role="alert" className="text-sm text-destructive">{warning}</p>}
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={disabled} onClick={submit}>{t('runtime.' + action)}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

type Request = { action: Action; generation: number; engine: string }
const icons = { restart: RotateCcw, enable: Power, disable: PowerOff }

function PowerButton({ action, menu, disabled, choose }: { action: Action; menu?: boolean; disabled: boolean; choose: () => void }) {
  const { t } = useTranslation()
  const Icon = icons[action]
  const label = <><Icon className="size-4" />{t('runtime.' + action)}</>
  if (menu) return <DropdownMenuItem disabled={disabled} onSelect={event => { event.preventDefault(); choose() }}>{label}</DropdownMenuItem>
  return <Button size="sm" variant="outline" disabled={disabled} onClick={choose}>{label}</Button>
}

function usePowerControl(uuid: string, menu = false) {
  const command = useRuntimeCommand(uuid, menu)
  const client = useQueryClient()
  const switching = useIsMutating({ mutationKey: runtimeKeys.change(uuid) })
  const power = useIsMutating({ mutationKey: runtimeKeys.power(uuid) })
  const status = usePowerStatus(uuid)
  async function submit(row: ServerAssignment, operation: Action) {
    if (row.switch || client.isMutating({ mutationKey: runtimeKeys.change(uuid) }) || client.isMutating({ mutationKey: runtimeKeys.power(uuid) })) return
    status.start(operation)
    try {
      await command.mutateAsync({ uuid, operation, progress: status.progress, target: { engine: row.engine, expected_generation: row.generation } })
      status.done('ok')
    } catch { status.done('error') }
  }
  return { submit, busy: !!switching || !!power || command.isPending }
}

export function RuntimeActions({ node, row, menu, enableUrl, blocked }: Props) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const command = usePowerControl(node.node_uuid, menu)
  const [request, setRequest] = useState<Request>()
  const canManage = hasPermission(admin, 'nodes', 'update_core') && hasPermission(admin, 'cores', 'read')
  if (!canManage || !(confirmedRunning(row) || confirmedDisabled(row)) || !node.capabilities.includes('core.runtime.v1')) return null
  const supported = node.capabilities.includes('core.power.v2')
  if (row.runtime_status === 'disabled') return supported && menu && enableUrl ? <DropdownMenuItem asChild>
    <Link to={enableUrl}><Power />{t('runtime.enable')}</Link>
  </DropdownMenuItem> : null
  const actions: Action[] = supported ? ['restart', 'disable'] : ['restart']
  const disabled = !!row.switch || command.busy || !!blocked
  return <>
    {actions.map(action => <PowerButton key={action} action={action} menu={menu} disabled={disabled}
      choose={() => setRequest({ action, generation: row.generation, engine: row.engine })} />)}
    {request && <RuntimeConfirmation action={request.action}
      disabled={disabled || request.generation !== row.generation || request.engine !== row.engine || !actions.includes(request.action)}
      name={node.display_name + ' · ' + NODE_CORES.find(core => core.id === row.engine)?.name + ' ' + (row.core_version ?? '')}
      cancel={() => setRequest(undefined)} submit={() => void command.submit(row, request.action)} />}
  </>
}
