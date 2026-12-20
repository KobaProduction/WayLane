import { switchStage, failureNotice, useCoreChange, useSwitchResult } from '@/features/manage-server-runtime'
import { CoreChangeProgress } from './core-change-progress'
import { changeCore, type CoreRequest } from '../model/core-change'
import { InstallCore } from './install-core'
import { useState, type ReactNode } from 'react'
import { Check } from 'lucide-react'
import { releaseChannel, type ImageSelection } from '@/entities/core-release'
import { BlazeAssignmentReceipt } from './node-blazecore-panel'
import { useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { NODE_CORES, selectedAssignments, confirmedRunning, confirmedDisabled, useServerAssignments, type NodeRegistration, type ServerAssignment, type StandaloneCoreId } from '@/entities/node'
import { useConfigurationOptions, XrayWarnings, type ConfigurationOption } from '@/entities/core-config'
import { AssignmentPlanDialog, type AssignmentPlan } from '@/features/apply-core-profile'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { Card, CardContent } from '@/shared/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { compatibleConfiguration, preferredEngine, serverAction, supportsSelection } from '../model/server-selection'
import { submitServerAction } from '../model/server-core'
import type { UnresolvedNodeAssignments } from './node-registry-panel-state'

type Props = { extraActions?: ReactNode; node: NodeRegistration; receipts: UnresolvedNodeAssignments; canManage: boolean }
type Loaded = Props & { rows: ServerAssignment[]; refresh: () => void }
type Step = ReturnType<typeof serverAction>
type Selection = { engine: StandaloneCoreId; id: string }

function useSelection(engine: StandaloneCoreId, row: ServerAssignment | undefined, rows: ServerAssignment[], initial?: CoreRequest) {
  const [params] = useSearchParams()
  const [draft, setDraft] = useState<Selection | undefined>(() => initial && { engine: initial.engine, id: initial.config?.id ?? '' })
  const choice = draft?.engine === engine ? draft : undefined
  const options = useConfigurationOptions()
  const requested = engine === 'xray' && !choice ? params.get('config') : null
  const id = choice?.id ?? requested ?? row?.config_id ?? ''
  const selected = options.data?.find(option => option.id === id && compatibleConfiguration(engine, option))
  const step = serverAction(engine, rows)
  const stale = (!!choice?.id && !selected) ||
    (!!requested && (!selected?.saved || String(selected.saved.revision) !== params.get('revision'))) ||
    (!!row?.reinstall_required && !!row.config_id && !selected)
  return { engine, options, retain: confirmedDisabled(row) && !!row.config_id, assignedName: choice ? null : row?.name, selected: stale ? undefined : selected, step, setDraft, stale }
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
    <AlertDialogTrigger asChild>
      <Button className="h-9 max-sm:w-9 max-sm:px-0" disabled={disabled || !option}>
        <Check aria-hidden="true" className="size-4 sm:hidden" /><span className="max-sm:sr-only">{label}</span>
      </Button>
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{label}</AlertDialogTitle>
        <AlertDialogDescription>{changed ? t('serverCore.changed') :
          t('serverCore.confirm_' + step.action, { name: option?.name, engine: NODE_CORES.find(core => core.id === step.row?.engine)?.name })}</AlertDialogDescription>
        {!changed && step.row?.engine === 'xray' && <XrayWarnings report={option?.saved} />}
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={disabled || changed} onClick={() => request && send(request)}>{label}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

function ConfigurationPicker({ selection, locked }: { selection: ReturnType<typeof useSelection>; locked: boolean }) {
  const { t } = useTranslation()
  const { options, selected, setDraft, engine } = selection
  const placeholder = options.isPending ? 'nodes.workspace.loading' : options.data?.length === 0 ? 'serverCore.empty' : 'serverCore.choose'
  return <div className="min-w-0 space-y-1.5">
    <label className="text-sm font-medium" htmlFor="server-config">{t('core.configuration')}</label>
    <Select value={selected?.id ?? ''} disabled={locked || options.isError || options.isPending}
      onValueChange={id => setDraft({ engine, id: id === 'none' ? '' : id })}>
      <SelectTrigger id="server-config" className="w-full [&>span]:truncate [&>svg]:shrink-0">
        <SelectValue placeholder={selection.assignedName || t(placeholder)} />
      </SelectTrigger>
      <SelectContent className="max-w-[calc(100vw-2rem)]">
        {selected && !selection.retain && <SelectItem value="none">{t('serverCore.noConfig')}</SelectItem>}
        {!options.data?.length && <SelectItem value="empty" disabled className="text-muted-foreground data-[disabled]:opacity-100">{t('serverCore.empty')}</SelectItem>}
        {options.data?.map(item => {
          const incompatible = !compatibleConfiguration(engine, item)
          const partial = engine === 'xray' && !incompatible && !!item.saved?.xray_warnings?.length
          return <SelectItem key={item.id} value={item.id} disabled={incompatible} className="break-all">
            {item.name}{incompatible && ' · ' + t('serverCore.incompatible')}{partial && ' · ' + t('vpnLibrary.partial')}
          </SelectItem>
        })}
      </SelectContent>
    </Select>
  </div>
}

function ServerSelection(props: Loaded & { selection: ReturnType<typeof useSelection>; installed: boolean; action: ReactNode }) {
  const { t } = useTranslation()
  const { node, receipts, canManage } = props
  const { selection, installed } = props
  const { engine, options, selected, step, stale } = selection
  const { operation, close } = useSubmission(props)
  const preview = operation.data
  const unresolved = receipts.unresolvedProfiles[node.node_uuid]
  const locked = !canManage || operation.isPending || !!unresolved
  const blocked = locked || options.isError || step.action === 'waiting' || !supportsSelection(node, engine)
  return <>
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-y-3 border-t pt-3 has-[>button]:gap-x-3">
      <ConfigurationPicker selection={selection} locked={locked} />
      {canManage && !props.extraActions && (installed ? <ConfirmSelection step={step} option={selected} disabled={blocked} send={operation.mutate} /> : props.action)}
    </div>
    {engine === 'xray' && <XrayWarnings report={selected?.saved} />}
    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground empty:hidden">
      {stale && !options.isPending && <span role="alert">{t('serverCore.changed')}</span>}
      {options.isError && <button onClick={() => void options.refetch()}>{t('nodes.details.loadFailed')} · {t('nodes.workspace.refresh')}</button>}
      {installed && step.action === 'waiting' && <button onClick={props.refresh}>{t('nodes.workspace.refresh')}</button>}
    </div>
    {unresolved && canManage && <BlazeAssignmentReceipt pending={unresolved} refresh={props.refresh}
      update={next => receipts.setUnresolved(node.node_uuid, next)} />}
    {preview && <AssignmentPlanDialog url={preview.url} revision={preview.config.revision} name={preview.config.name} initial={[preview.item]} onClose={close} />}
  </>
}

function initialChoice(change?: CoreRequest): Partial<Record<StandaloneCoreId, ImageSelection>> {
  if (!change?.image) return {}
  return { [change.engine]: { channel: releaseChannel(change.image), id: change.image.id } }
}

function CoreControls(props: Loaded & { submit: (change: CoreRequest) => void; initial?: CoreRequest }) {
  const [params] = useSearchParams()
  const { t } = useTranslation()
  const { node, rows, canManage, receipts } = props
  const active = selectedAssignments(rows)
  const current = active.length === 1 && (confirmedRunning(active[0]) || confirmedDisabled(active[0])) ? active[0] : undefined
  const [draft, setDraft] = useState<StandaloneCoreId | undefined>(props.initial?.engine)
  const [choices, setChoices] = useState(() => initialChoice(props.initial))
  const retry = active.length === 1 && active[0].retry_install ? active[0] : undefined
  const resume = params.get('install') === 'blazecore' && supportsSelection(node, 'blazecore')
  const engine = retry?.engine ?? draft ?? current?.engine ?? (resume ? 'blazecore' : preferredEngine(node, rows))
  const selection = useSelection(engine, current?.engine === engine ? current : undefined, rows, props.initial)
  if (active.length && !current && !retry) return <PendingCore active={active} refresh={props.refresh} />
  const locked = !canManage || !!receipts.unresolvedProfiles[node.node_uuid]
  function selectImage(next: ImageSelection) {
    setDraft(engine)
    setChoices(previous => ({ ...previous, [engine]: next }))
  }
  const picker = { engine, setEngine: setDraft }
  return <>
    {retry && <p role="alert" className="text-sm text-destructive">{t('runtime.installFailed', { version: retry.requested_version })}</p>}
    <InstallCore key={engine} extraActions={props.extraActions} node={node} rows={rows} current={current} {...picker} canManage={!locked}
      selection={choices[engine]} select={selectImage} submit={props.submit} config={selection.selected} stale={selection.stale || (!!props.initial?.config && selection.options.isPending)}
      configuration={(installed, action) => <ServerSelection {...props} selection={selection} installed={installed} action={action} />} />
  </>
}

export function ServerCoreForm(props: Props) {
  const { t } = useTranslation()
  const assignments = useServerAssignments(true, 'presence')
  const uuid = props.node.node_uuid
  const { progress, submit, dismiss } = useCoreChange<CoreRequest>(uuid, (change, report) =>
    changeCore(change, report, item => props.receipts.setUnresolved(uuid, item)))
  const remote = useSwitchResult(uuid, assignments.data?.get(uuid), !!progress)
  const refresh = () => { void assignments.refetch() }
  if (progress?.status === 'pending') return <CoreChangeProgress {...progress} />
  if (assignments.isError) return <Button variant="outline" onClick={refresh}>{t('nodes.details.loadFailed')} · {t('nodes.workspace.refresh')}</Button>
  if (!assignments.data) return <p role="status">{t('nodes.workspace.loading')}</p>
  const rows = assignments.data.get(props.node.node_uuid) ?? []
  const { active, failure } = remote
  if (active) return <CoreChangeProgress change={active} stages={[switchStage(active.status)]} />
  return <>
    {failure && <CoreChangeProgress change={failure} failed stages={[failure.status === 'error' ? 'staging' : 'restoring']}
      notice={failureNotice(new Error(failure.status), 'staging')} dismiss={remote.dismiss} />}
    {progress && <CoreChangeProgress {...progress} failed={progress.status === 'error'} dismiss={dismiss} />}
    <CoreControls {...props} rows={rows} refresh={refresh} submit={submit} initial={progress?.status === 'error' ? progress.change : undefined} />
  </>
}

function PendingCore({ active, refresh }: { active: ServerAssignment[]; refresh: () => void }) {
  const { t } = useTranslation()
  return <Card><CardContent className="space-y-3 p-4">
    {active.map(row => <div key={row.engine} className="flex flex-wrap items-center gap-3 text-sm">
      <strong>{NODE_CORES.find(core => core.id === row.engine)?.name} {row.core_version ?? row.requested_version}</strong>
      <span role="status">{t(active.length > 1 ? 'runtime.conflict' : row.runtime_status === 'error' ? 'nodes.workspace.error' : 'serverCore.waiting')}</span>
      <Button variant="link" onClick={refresh}>{t('nodes.workspace.refresh')}</Button>
    </div>)}
  </CardContent></Card>
}
