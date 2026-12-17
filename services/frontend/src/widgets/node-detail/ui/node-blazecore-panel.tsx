import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { $fetch } from '@/shared/api/http'
import { AssignmentPlanDialog, assignmentError, type AssignmentPlan } from '@/features/apply-core-profile'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Badge } from '@/shared/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { BLAZE_IMAGE_PREFIX, PROTOCOLS, type BlazeReleaseSelection, type Lifecycle, type Profile, type Access, type Usage } from '../model/blaze-node-profile'
import { useBlazeNodePanel, type BlazeNodePanelState, type BlazeNodePanelProps } from '../model/use-blaze-node-panel'
import { NodeBlazeCoreNativeEditor } from './node-blazecore-native-editor'

export type { UnresolvedNodeAssignment } from '../model/use-blaze-node-panel'

const selectClass = 'border-input bg-background min-h-10 w-full min-w-0 rounded-md border px-3 text-sm'

function BlazeReceiptNotices({ state }: { state: BlazeNodePanelState }) {
  const { unresolved, canManage, rechecking, editor, checkUnresolved, resolvedAssignment } = state
  return (
    <>
      {unresolved && canManage && <div className="flex flex-wrap items-center gap-2" aria-busy={rechecking}>
        <p role="status" className="text-sm text-muted-foreground">
          {editor(unresolved.item.plan.error_code === 'status_unknown' ? 'statusUnknown' :
            unresolved.item.plan.status === 'queued' ? 'waitingForNode' : 'statusUnknown')}
        </p>
        <Button size="sm" variant="outline" disabled={rechecking} onClick={() => void checkUnresolved()}>
          {editor(rechecking ? 'recheckingStatus' : 'recheckStatus')}
        </Button>
      </div>}
      {resolvedAssignment && canManage && <p role="status" className="text-sm">
        {editor(resolvedAssignment.plan.status === 'applied' ? 'nodeApplied' : assignmentError(resolvedAssignment.plan.error_code))}
        {resolvedAssignment.appliedRuntime && <>{' · '}{editor('confirmedRuntime')}{' '}
          <bdi dir="ltr">{resolvedAssignment.appliedRuntime.epoch.slice(0, 8)} / {resolvedAssignment.appliedRuntime.generation}</bdi></>}
      </p>}
    </>
  )
}

function BlazeReleaseControls({ state }: { state: BlazeNodePanelState }) {
  const { lifecycle, tr, canManage, supported, managed, releaseSelection, setReleaseSelection, busy, error, customImage, setCustomImage, ask, base, validReleaseImage, releaseAllowed, releaseImage } = state
  if (!lifecycle) return null
  const canSend = !busy && !error && lifecycle.status !== 'pending'
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{tr(lifecycle.status ?? 'unconfigured')}</Badge>
        {lifecycle.configured && <span className="text-xs text-muted-foreground">{tr('generation')}: {lifecycle.applied_generation ?? 0}/{lifecycle.generation}</span>}
      </div>
      {lifecycle.error_code && <p className="break-all text-xs text-destructive">{lifecycle.error_code}</p>}
      {canManage && supported && <div className="space-y-2">
        <label className="block space-y-1 text-sm">
          <span>{tr('releaseChannel')}</span>
          <Select value={releaseSelection} onValueChange={value => setReleaseSelection(value as BlazeReleaseSelection)} disabled={!canSend}>
            <SelectTrigger aria-label={tr('releaseChannel')}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="stable">Stable 0.1.3</SelectItem>
              <SelectItem value="nightly">Nightly · master 7eee57e (0.3.7)</SelectItem>
              <SelectItem value="custom">{tr('customRelease')}</SelectItem>
            </SelectContent>
          </Select>
        </label>
        {releaseSelection === 'custom' && <label className="block space-y-1 text-sm">
          <span>{tr('imageDigest')}</span>
          <Input value={customImage} onChange={event => setCustomImage(event.target.value)} placeholder={BLAZE_IMAGE_PREFIX + '…'} spellCheck={false} autoComplete="off" disabled={!canSend} />
        </label>}
        <p className="break-all text-xs text-muted-foreground">{releaseSelection === 'custom' ? tr('customImageWarning') : releaseImage}</p>
        <p className="text-xs text-muted-foreground">{tr('releaseSwitchWarning')}</p>
        {!releaseAllowed && <p role="status" className="text-sm text-destructive">{tr('releaseUnsupported')}</p>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={!canSend || !managed || !validReleaseImage || !releaseAllowed || (lifecycle.configured && lifecycle.status !== 'stopped')}
            onClick={() => ask(base, { action: 'deploy', expected_generation: lifecycle.generation, image: releaseImage }, 'deploy', 'deployWarning')}>{tr('deploy')}</Button>
        <Button size="sm" variant="outline" disabled={busy || error || !lifecycle.configured || lifecycle.status === 'stopped'}
          onClick={() => ask(base, { action: 'stop', expected_generation: lifecycle.generation }, 'stop', 'stopWarning')}>{tr('stop')}</Button>
        </div>
      </div>}
    </div>
  )
}

interface PublicProfileProps { state: BlazeNodePanelState; profile: Profile; lifecycle: Lifecycle }

function BlazePublicProfile({ state, profile, lifecycle }: PublicProfileProps) {
  const { tr, editor, host, setHost, canEdit, presetId, setPresetId, canReadPresets, presets, ports, setPorts, canManage, canSave, ask, base, parsed, canBindTLS } = state
  return (
    <section className="space-y-3 border-t pt-4">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">{tr('profileTitle')}</h3>
        <p className="text-xs text-muted-foreground">{tr('profileDescription')}</p>
      </div>
      <p className="text-sm">{tr('revision')}: {profile.applied_revision ?? 0}/{profile.revision} · {tr(profile.status ?? 'unconfigured')}</p>
      {profile.last_error && <p className="break-all text-xs text-destructive">{editor(assignmentError(profile.last_error))}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="min-w-0 space-y-1 text-sm"><span>{tr('hostname')}</span>
          <Input value={host} onChange={e => setHost(e.target.value)} placeholder="vpn.example.com" maxLength={253} disabled={!canEdit}/>
        </label>
        <label className="min-w-0 space-y-1 text-sm"><span>{tr('preset')}</span>
          <select className={selectClass} value={presetId} onChange={e => setPresetId(e.target.value)} disabled={!canEdit || !canReadPresets}>
            <option value="">{tr('selectPreset')}</option>
            {profile.preset_id && !presets.some(p => p.id === profile.preset_id) && <option value={profile.preset_id}>{profile.preset_id}</option>}
            {presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {PROTOCOLS.map(p => <label key={p} className="min-w-0 space-y-1 text-sm"><span>{p.toUpperCase()} · TCP/TLS</span>
          <Input value={ports[p]} inputMode="numeric" placeholder={tr('disabled')} onChange={e => setPorts(old => ({ ...old, [p]: e.target.value }))} disabled={!canEdit}/>
        </label>)}
      </div>
      {canManage && <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!canSave} onClick={() => ask(base + '/profile', {
          expected_generation: lifecycle.generation, expected_revision: profile.revision, host, preset_id: presetId, ports: parsed,
        }, 'apply', 'applyWarning')}>{tr('apply')}</Button>
        <Button size="sm" variant="outline" disabled={!canEdit || !canBindTLS || Object.keys(profile.ports).length === 0}
          onClick={() => ask(base + '/profile', { expected_generation: lifecycle.generation,
            expected_revision: profile.revision, ports: {} }, 'disablePublic', 'disableWarning')}>{tr('disablePublic')}</Button>
      </div>}
    </section>
  )
}

function matchingPreview(state: BlazeNodePanelState, lifecycle: Lifecycle, profile: Profile) {
  const { preview, canPlan, node, selectedSavedConfig } = state
  if (!preview || !canPlan || !selectedSavedConfig) return null
  const { target } = preview.item
  if (target.node_uuid !== node.node_uuid || target.generation !== lifecycle.generation || target.profile_revision !== profile.revision) return null
  if (preview.config.id !== selectedSavedConfig.id || preview.config.revision !== selectedSavedConfig.revision) return null
  return preview
}

function assignmentBlockLabel(code: string) {
  return code === 'updateNode' || code === 'waitingForNode' ? code : assignmentError(code)
}

function SavedCatalogStatus({ state }: { state: BlazeNodePanelState }) {
  const { editor, canManage, canReadPresets, savedConfigs, savedConfigsError } = state
  if (!canManage) return null
  if (!canReadPresets) return <p role="status" className="text-sm text-muted-foreground">{editor('savedCatalogPermission')}</p>
  if (savedConfigsError) return <p role="alert" className="text-sm text-destructive">{editor('savedCatalogUnavailable')}</p>
  if (!savedConfigs.length) return <p role="status" className="text-sm text-muted-foreground">{editor('noSavedConfigurations')}</p>
  return <p className="text-xs text-muted-foreground">{editor('nodeCompatibilityHint')}</p>
}

function SavedPlanTargetPicker({ state }: { state: BlazeNodePanelState }) {
  const { editor, canManage, canReadPresets, savedConfigs, savedConfigsError, selectedSavedConfigId, setSelectedSavedConfigId,
    canEdit, canPlan, selectedSavedConfig, checking, checkAssignment, assignmentBlock } = state
  if (!canManage || !canReadPresets) return null
  return <>
      <label className="block min-w-0 space-y-1 text-sm"><span>{editor('chooseSaved')}</span>
        <select className={selectClass} value={selectedSavedConfigId} onChange={event => setSelectedSavedConfigId(event.target.value)} disabled={!canEdit || savedConfigsError}>
          <option value="">{editor('chooseSaved')}</option>
          {savedConfigs.map(item => <option key={item.id} value={item.id}>{item.name} · v{item.revision}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <Link className="inline-flex min-h-9 items-center rounded-md border px-3 text-sm hover:bg-muted" to="/nodes/cores?engine=blazecore">
          {editor('openCoreCatalog')}
        </Link>
        <Button size="sm" disabled={!canPlan || !selectedSavedConfig || checking} onClick={() => void checkAssignment()}>
          {editor('checkNodeCompatibility')}
        </Button>
      </div>
      {assignmentBlock && <p role="status" className="text-sm text-muted-foreground">{editor(assignmentBlockLabel(assignmentBlock))}</p>}
      {checking && <p role="status" className="text-sm text-muted-foreground">{editor('checkingPlan')}</p>}
  </>
}

function SavedBlazeProfile({ state, profile, lifecycle }: PublicProfileProps) {
  const { editor, savedConfigs, node, onUnresolved, setPreview, refresh } = state
  const preview = matchingPreview(state, lifecycle, profile)
  function finish(submitted: boolean, items: AssignmentPlan[]) {
    const item = items.find(candidate => candidate.target.node_uuid === node.node_uuid)
    if (item && preview) onUnresolved({ url: preview.url, item })
    setPreview(null)
    if (submitted) void refresh()
  }
  return (
    <section className="space-y-3 border-t pt-4" aria-label={editor('savedAssignment')}>
      <h3 className="text-sm font-semibold">{editor('savedAssignment')}</h3>
      <p className="text-xs text-muted-foreground">{editor('assignmentHint')}</p>
      {profile.source_config_id && <p className="break-words text-xs text-muted-foreground">
        {editor('planProfile')}: {savedConfigs.find(item => item.id === profile.source_config_id)?.name ?? editor('savedAssignment')}
        {' · '}v{profile.source_config_revision ?? '?'}
      </p>}
      <SavedCatalogStatus state={state} />
      <SavedPlanTargetPicker state={state} />
      {preview && <AssignmentPlanDialog url={preview.url} revision={preview.config.revision} name={preview.config.name} initial={[preview.item]} onClose={finish} />}
    </section>
  )
}

function BlazeAccessControls({ state, lifecycle, access }: { state: BlazeNodePanelState; lifecycle: Lifecycle; access: Access }) {
  const { tr, groupId, setGroupId, canEdit, canReadGroups, groups, canManage, validGroup, selectedGroup, ask, base } = state
  return (
    <section className="space-y-3 border-t pt-4">
      <h3 className="text-sm font-semibold">{tr('accessTitle')}</h3>
      <p className="text-xs text-muted-foreground">{tr('accessDescription')}</p>
      <label className="block space-y-1 text-sm"><span>{tr('group')}</span>
        <select className={selectClass} value={groupId} onChange={e => setGroupId(e.target.value)} disabled={!canEdit || !canReadGroups}>
          <option value="">{tr('noGroup')}</option>
          {access.group_id !== null && !groups.some(g => g.id === access.group_id) && <option value={access.group_id}>{access.group_id}</option>}
          {groups.map(g => <option key={g.id} value={g.id} disabled={g.is_disabled}>{g.name}</option>)}
        </select>
      </label>
      {canManage && <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!canEdit || !validGroup || selectedGroup === access.group_id} onClick={() =>
          ask(base + '/access', { expected_generation: lifecycle.generation, group_id: selectedGroup }, 'saveGroup', 'groupWarning')}>{tr('saveGroup')}</Button>
        <Button size="sm" variant="outline" disabled={!canEdit || access.group_id === null}
          onClick={() => ask(base + '/access', { expected_generation: lifecycle.generation, group_id: null }, 'unbind', 'groupWarning')}>{tr('unbind')}</Button>
      </div>}
    </section>
  )
}

function BlazeUsageToggle({ base, canReadSettings, t }: Pick<BlazeNodePanelState, 'base' | 'canReadSettings' | 't'>) {
  const [showUsage, setShowUsage] = useState(false)
  return (
    <div className="rounded-md border">
      <Button type="button" variant="ghost" className="w-full justify-between px-3 text-sm" aria-expanded={showUsage}
        onClick={() => setShowUsage(value => !value)}>{t('nodes.eventTable.traffic')} <span aria-hidden>{showUsage ? '−' : '+'}</span></Button>
      {showUsage && <BlazeUsageHistory base={base} canReadSettings={canReadSettings} />}
    </div>
  )
}

function BlazeActionDialog({ state }: { state: BlazeNodePanelState }) {
  const { action, busy, setAction, submit, tr } = state
  return (
    <AlertDialog open={action !== null} onOpenChange={open => { if (!open && !busy) setAction(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{action?.title}</AlertDialogTitle><AlertDialogDescription>{action?.description}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel disabled={busy}>{tr('cancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={e => { e.preventDefault(); void submit() }}>{tr('confirm')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function RunningBlazeConfiguration({ state }: { state: BlazeNodePanelState }) {
  const { running, managed, lifecycle, profile, access } = state
  if (!running || !managed || !profile || !access || !lifecycle) return null
  return <>
    <div className="space-y-4">
      <BlazePublicProfile state={state} profile={profile} lifecycle={lifecycle} />
      <SavedBlazeProfile state={state} profile={profile} lifecycle={lifecycle} />
      <BlazeAccessControls state={state} lifecycle={lifecycle} access={access} />
    </div>
  </>
}

function BlazeNativeProfile({ state }: { state: BlazeNodePanelState }) {
  const { nativeEditorSupported, running, managed, profile, lifecycle, canManage, canBindTLS, base, busy, error, unresolved, manualNativeBlock, refresh } = state
  if (!(nativeEditorSupported && running && managed && profile && canManage && canBindTLS && lifecycle)) return null
  return <NodeBlazeCoreNativeEditor base={base} generation={lifecycle.generation} revision={profile.revision}
    disabled={busy || error || !!unresolved || manualNativeBlock !== null} onApplied={refresh} />
}

export function NodeBlazeCorePanel(props: BlazeNodePanelProps) {
  const state = useBlazeNodePanel(props)
  const { tr, t, busy, refresh, supported, managed, error, lifecycle, running, base, canReadSettings } = state
  return <section className="min-w-0 space-y-3 border-t pt-3" aria-label="BlazeCore">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">BlazeCore</h2>
        <p className="text-xs text-muted-foreground">{tr('description')}</p>
      </div>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void refresh()}>{tr('refresh')}</Button>
    </div>
    {!supported || !managed ? <p role="status" className="text-sm text-muted-foreground">{tr('capability')}{' '}
      <Link to={'?tab=operations'} className="font-medium text-primary hover:underline">{t('nodes.workspace.updates')}</Link>
    </p> : null}
    {error && <p role="alert" className="text-sm text-destructive">{tr('loadFailed')}</p>}
    <BlazeReceiptNotices state={state} />
    <BlazeReleaseControls state={state} />
    {managed && supported && lifecycle && !running && <p className="text-sm text-muted-foreground">{t('nodes.eventTable.coreNotRunning')}</p>}
    <RunningBlazeConfiguration state={state} />
    <BlazeNativeProfile state={state} />
    {lifecycle?.configured && <BlazeUsageToggle base={base} canReadSettings={canReadSettings} t={t} />}
    <BlazeActionDialog state={state} />
  </section>
}

/** Historical observations stay available after stop, without loading empty forms. */
function BlazeUsageHistory({ base, canReadSettings }: { base: string; canReadSettings: boolean }) {
  const { t } = useTranslation()
  const tr = (key: string) => t('nodes.blazecore.' + key)
  const [usage, setUsage] = useState<Usage[] | null>(null)
  const [billing, setBilling] = useState<boolean | null>(null)
  const [offset, setOffset] = useState(0)
  const [reload, setReload] = useState(0)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let cancelled = false
    setLoading(true); setError(false); setUsage(null)
    $fetch<{ items: Usage[]; billing: boolean }>(base + '/usage', { query: { limit: 50, offset } }).then(data => {
      if (!cancelled) { setUsage(data.items); setBilling(data.billing) }
    }).catch(() => { if (!cancelled) setError(true) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [base, offset, reload])
  return <section className="space-y-2 border-t p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      {billing !== null && <span className="text-xs text-muted-foreground">{tr(billing ? 'billingEnabled' : 'diagnostic')}</span>}
      <Button variant="outline" size="sm" disabled={loading} onClick={() => setReload(value => value + 1)}>{tr('refresh')}</Button>
    </div>
    {canReadSettings && <Link to="/settings/traffic-accounting" className="text-sm text-primary hover:underline">{tr('accountingSettings')}</Link>}
    {error && <p role="alert" className="text-sm text-destructive">{tr('loadFailed')}</p>}
    {loading && <p role="status" className="text-sm text-muted-foreground">{t('nodes.workspace.loading')}</p>}
    {usage && usage.length === 0 && <p className="text-sm text-muted-foreground">{tr('noUsage')}</p>}
    {usage && usage.length > 0 && <div className="min-w-0 rounded-md border">
      <Table className="min-w-[420px]"><TableHeader><TableRow><TableHead>{tr('subject')}</TableHead><TableHead className="text-end">{tr('upload')}</TableHead><TableHead className="text-end">{tr('download')}</TableHead></TableRow></TableHeader>
        <TableBody>{usage.map(row => <TableRow key={row.epoch + row.subscription_uuid}>
          <TableCell className="break-all py-1.5 text-xs font-mono">{row.subscription_uuid}<span className="block text-muted-foreground">{row.epoch}</span></TableCell>
          <TableCell className="py-1.5 text-end text-xs tabular-nums">{row.uplink}</TableCell><TableCell className="py-1.5 text-end text-xs tabular-nums">{row.downlink}</TableCell>
        </TableRow>)}</TableBody></Table>
    </div>}
    {(offset > 0 || (usage?.length ?? 0) >= 50) && <div className="flex items-center justify-end gap-2">
      <Button size="sm" variant="outline" disabled={loading || offset === 0} onClick={() => setOffset(v => Math.max(0, v - 50))}>{tr('previous')}</Button>
      <span className="text-xs tabular-nums text-muted-foreground">{offset / 50 + 1}</span>
      <Button size="sm" variant="outline" disabled={loading || (usage?.length ?? 0) < 50 || offset >= 100000} onClick={() => setOffset(v => v + 50)}>{tr('next')}</Button>
    </div>}
  </section>
}
