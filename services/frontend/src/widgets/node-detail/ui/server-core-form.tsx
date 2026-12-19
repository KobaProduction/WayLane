import { RuntimeActions } from '@/features/manage-server-runtime'
import { InstallCore } from './install-core'
import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { NODE_CORES, selectedAssignments, confirmedRunning, useServerAssignments, type NodeRegistration, type ServerAssignment, type StandaloneCoreId } from '@/entities/node'
import { CORE_CONFIGURATIONS_PATH, useConfigurationOptions, type ConfigurationOption } from '@/entities/core-config'
import { AssignmentPlanDialog, type AssignmentPlan } from '@/features/apply-core-profile'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { Card, CardContent } from '@/shared/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { serverAction, supportsSelection } from '../model/server-selection'
import { submitServerAction } from '../model/server-core'
import type { UnresolvedNodeAssignments } from './node-registry-panel-state'

type Props = { node: NodeRegistration; receipts: UnresolvedNodeAssignments; canManage: boolean }
type Loaded = Props & { rows: ServerAssignment[]; refresh: () => void }
type Step = ReturnType<typeof serverAction>
type Selection = { engine: StandaloneCoreId; id: string }

function useSelection(row: ServerAssignment, rows: ServerAssignment[]) {
  const [draft, setDraft] = useState<Selection>()
  const engine = row.engine
  const options = useConfigurationOptions(engine)
  const id = draft?.id ?? rows.find(row => row.engine === engine)?.config_id ?? ''
  const selected = options.data?.find(option => option.id === id)
  const step = serverAction(engine, rows)
  return { engine, options, selected, step, setDraft }
}

function useSubmission({ node, refresh, receipts }: Loaded) {
  const { t } = useTranslation()
  const operation = useMutation({
    mutationFn: ({ step, option }: { step: Step; option: ConfigurationOption }) => submitServerAction(node, step, option),
    retry: false,
    onSuccess: result => { if (!result) toast.success(t('serverCore.queued')) },
    onError: () => toast.error(t('serverCore.failed')),
    onSettled: refresh,
  })
  function close(submitted: boolean, items: AssignmentPlan[]) {
    const item = items.find(candidate => candidate.target.node_uuid === node.node_uuid)
    if (item && operation.data) receipts.setUnresolved(node.node_uuid, { url: operation.data.url, item })
    operation.reset()
    if (submitted) refresh()
  }
  return { operation, close }
}

type Confirm = { step: Step; option?: ConfigurationOption; disabled: boolean; send: (value: { step: Step; option: ConfigurationOption }) => void }

function ConfirmSelection({ step, option, disabled, send }: Confirm) {
  const { t } = useTranslation()
  const label = t('serverCore.' + step.action)
  const [request, setRequest] = useState<{ step: Step; option: ConfigurationOption }>()
  const changed = JSON.stringify(request) !== JSON.stringify({ step, option })
  return <AlertDialog onOpenChange={open => setRequest(open && option ? { step, option } : undefined)}>
    <AlertDialogTrigger asChild><Button disabled={disabled || !option}>{label}</Button></AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{label}</AlertDialogTitle>
        <AlertDialogDescription>{changed ? t('serverCore.changed') :
          t('serverCore.confirm_' + step.action, { name: option?.name, engine: NODE_CORES.find(core => core.id === step.row?.engine)?.name })}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={disabled || changed} onClick={() => request && send(request)}>{label}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

function ServerSelection(props: Loaded & { row: ServerAssignment }) {
  const { t } = useTranslation()
  const { node, receipts, canManage } = props
  const { engine, options, selected, step, setDraft } = useSelection(props.row, props.rows)
  const { operation, close } = useSubmission(props)
  const preview = operation.data
  const unresolved = receipts.unresolvedProfiles[node.node_uuid]
  const locked = !canManage || operation.isPending || !!unresolved
  const blocked = locked || options.isError || step.action === 'waiting' || !supportsSelection(node, engine)
  return <Card><CardContent className="space-y-3 p-4">
    <div className="flex flex-wrap items-end gap-3">
      <div className="min-w-40 flex-1 space-y-1.5">
        <span className="text-sm text-muted-foreground">{t('nodes.workspace.core')}</span>
        <p className="h-9 py-2 text-sm font-medium">{NODE_CORES.find(core => core.id === engine)?.name} {props.row.core_version}</p>
      </div>
      <div className="min-w-48 flex-[2] space-y-1.5">
        <label className="text-sm font-medium" htmlFor="server-config">{t('core.configuration')}</label>
        <Select value={selected?.id ?? ''} disabled={locked || options.isError || !options.data?.length}
          onValueChange={id => setDraft({ engine, id })}>
          <SelectTrigger id="server-config" className="w-full"><SelectValue placeholder={t(options.isPending ? 'nodes.workspace.loading' : 'serverCore.choose')} /></SelectTrigger>
          <SelectContent>{options.data?.map(item => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {canManage && <ConfirmSelection step={step} option={selected} disabled={blocked} send={operation.mutate} />}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
      <Link to={CORE_CONFIGURATIONS_PATH} className="text-primary hover:underline">{t('serverCore.library')}</Link>
      {options.isSuccess && !options.data.length && <span>{t('serverCore.noOptions')}</span>}
      {options.isError && <button onClick={() => void options.refetch()}>{t('nodes.details.loadFailed')} · {t('nodes.workspace.refresh')}</button>}
      {step.action === 'waiting' && <button onClick={props.refresh}>{t('nodes.workspace.refresh')}</button>}
      <RuntimeActions node={node} row={props.row} />
      {unresolved && <Link to="?tab=blazecore">{t('serverCore.review')}</Link>}
    </div>
    {preview && <AssignmentPlanDialog url={preview.url} revision={preview.config.revision} name={preview.config.name} initial={[preview.item]} onClose={close} />}
  </CardContent></Card>
}

export function ServerCoreForm(props: Props) {
  const { t } = useTranslation()
  const assignments = useServerAssignments(true)
  const refresh = () => { void assignments.refetch() }
  if (assignments.isError) return <Button variant="outline" onClick={refresh}>{t('nodes.details.loadFailed')} · {t('nodes.workspace.refresh')}</Button>
  if (!assignments.data) return <p role="status">{t('nodes.workspace.loading')}</p>
  const rows = assignments.data.get(props.node.node_uuid) ?? []
  const active = selectedAssignments(rows)
  if (!active.length) return <InstallCore {...props} rows={rows} />
  if (active.length === 1 && confirmedRunning(active[0])) {
    return <ServerSelection key={active[0].engine} {...props} row={active[0]} rows={rows} refresh={refresh} />
  }
  return <Card><CardContent className="space-y-3 p-4">
    {active.map(row => <div key={row.engine} className="flex flex-wrap items-center gap-3 text-sm">
      <strong>{NODE_CORES.find(core => core.id === row.engine)?.name}</strong>
      <span role="status">{t(active.length > 1 ? 'runtime.conflict' : row.runtime_status === 'error' ? 'runtime.failed' : 'serverCore.waiting')}</span>
      <RuntimeActions node={props.node} row={row} />
      <Button variant="link" onClick={refresh}>{t('nodes.workspace.refresh')}</Button>
    </div>)}
  </CardContent></Card>
}
