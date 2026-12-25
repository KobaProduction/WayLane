import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { Checkbox } from '@/shared/ui/checkbox'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { BlazeCoreAntiDpiProfileOptions } from './anti-dpi-profile-options'
import { validateAntiDpiStrategyOptions } from '../../lib/blaze-anti-dpi-validation'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { $fetch } from '@/shared/api/http'
import type { BlazeAntiDpiChange } from '../../lib/blaze-document-draft'
import { buildManualBinding, emptyManualBindingDraft, parseManualBinding, protocolBranches,
  type BranchChoice } from '../../lib/native-anti-dpi-binding'

import type { AntiDpiTransport, NativeAntiDpiProfile, NativeAntiDpiOverview, NativeInboundRoute } from '../../model/blaze/runtime-snapshots'

type PendingDelete = { kind: 'profile' | 'automatic'; name: string }

function useAntiDpiProfileDraft() {
  const [editProfile, setEditProfile] = useState<string | null>(null)
  const [profileName, setProfileName] = useState('')
  const [profileStrategy, setProfileStrategy] = useState('tls_record_split')
  const [profileOptions, setProfileOptions] = useState(() => JSON.stringify({ record_split_offsets: [4] }, null, 2))
  const [profileTouched, setProfileTouched] = useState(false)
  const [profileFieldErrors, setProfileFieldErrors] = useState<Record<string, boolean>>({})
  const [profileEditorGeneration, setProfileEditorGeneration] = useState(0)
  const handleProfileFieldValidity = useCallback((field: string, valid: boolean) => {
    setProfileFieldErrors(current => current[field] === valid
      ? current : { ...current, [field]: valid })
  }, [])
  const handleProfileDraftChange = useCallback(() => setProfileTouched(true), [])
  return { editProfile, setEditProfile, profileName, setProfileName, profileStrategy, setProfileStrategy, profileOptions, setProfileOptions,
    profileTouched, setProfileTouched, profileFieldErrors, setProfileFieldErrors, profileEditorGeneration, setProfileEditorGeneration,
    handleProfileFieldValidity, handleProfileDraftChange }
}

function useDirectProfileDraft(overview: NativeAntiDpiOverview, manualEditing?: string) {
  const [manualName, setManualName] = useState(manualEditing ?? '')
  const [initial] = useState(() => {
    if (!manualEditing) return emptyManualBindingDraft()
    const item = overview.manual.find(entry => entry.name === manualEditing)
    return item?.editable && item.binding ? parseManualBinding(item.binding, overview.profiles) : null
  })
  const [manualDraft, setManualDraft] = useState(initial ?? emptyManualBindingDraft())
  const manualBinding = useMemo(() => buildManualBinding(manualDraft), [manualDraft])
  const modified = initial !== null && (manualName !== (manualEditing ?? '') || JSON.stringify(manualDraft) !== JSON.stringify(initial))
  return { manualName, setManualName, manualEditing, manualDraft, setManualDraft, manualBinding, modified, supported: !!initial }
}

function useAutoProfileDraft() {
  const [autoInbound, setAutoInbound] = useState('')
  const [autoTransport, setAutoTransport] = useState<'https' | 'http3'>('https')
  const [autoTarget, setAutoTarget] = useState('')
  const [autoProfiles, setAutoProfiles] = useState<string[]>([])
  const [autoFallback, setAutoFallback] = useState('')
  function resetAuto() {
    setAutoTarget('')
    setAutoProfiles([])
    setAutoFallback('')
  }
  return { autoInbound, setAutoInbound, autoTransport, setAutoTransport, autoTarget, setAutoTarget, autoProfiles, setAutoProfiles,
    autoFallback, setAutoFallback, resetAuto }
}

type NativeAntiDpiProps = {
  mode: 'profiles' | 'manual' | 'automatic'
  onClose: () => void
  name?: string
  configId: string
  revision: number
  canEdit: boolean
  inbounds?: readonly NativeInboundRoute[]
  draftOverview: NativeAntiDpiOverview | null
  onStage: (change: BlazeAntiDpiChange) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
}
type Translate = (key: string, values?: Record<string, number | string>) => string
type Stage = (change: BlazeAntiDpiChange) => Promise<boolean>
type ControlFlags = { overview: NativeAntiDpiOverview; canWrite: boolean; pending: boolean; tr: Translate }

function AntiDpiAutomaticOverview({ overview, tr, canWrite, dirty, setDeleteTarget }: Omit<ControlFlags, 'pending'> & {
  dirty: boolean; setDeleteTarget: (target: PendingDelete) => void;
}) {
  if (overview.automatic.length === 0) return null
  return <div className="min-w-0 space-y-2 rounded-md border p-3">
        <h4 className="text-sm font-semibold">{tr('antiDpiConfiguredAutomatic')}</h4>
        {overview.automatic.map(item => <div key={item.inbound}
          className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
          <div className="min-w-0 space-y-1">
            <span className="block break-all font-medium">{item.inbound} · {item.transport.toUpperCase()}</span>
            <span className="block break-words text-xs text-muted-foreground">
              {tr('antiDpiConfigured', { profiles: item.profiles.join(', ') })}
            </span>
          </div>
          <Button type="button" size="sm" variant="outline" disabled={!canWrite || dirty}
            onClick={() => setDeleteTarget({ kind: 'automatic', name: item.inbound })}>
            {tr('antiDpiDisable')}
          </Button>
        </div>)}
      </div>
}

type ProfileData = ReturnType<typeof useAntiDpiProfileDraft>

function restoreProfile(draft: ProfileData) {
  const { setProfileEditorGeneration, setEditProfile, setProfileName, setProfileStrategy, setProfileOptions, setProfileTouched, setProfileFieldErrors } = draft
  setProfileEditorGeneration(current => current + 1)
  setEditProfile(null)
  setProfileName('')
  setProfileStrategy('tls_record_split')
  setProfileOptions(JSON.stringify({ record_split_offsets: [4] }, null, 2))
  setProfileTouched(false)
  setProfileFieldErrors({})
}

function selectProfileInto(draft: ProfileData, profile: NativeAntiDpiProfile) {
  const { setEditProfile, setProfileName, setProfileStrategy, setProfileOptions, setProfileTouched, setProfileFieldErrors } = draft
  setEditProfile(profile.name)
  setProfileName(profile.name)
  setProfileStrategy(profile.strategy)
  setProfileOptions(JSON.stringify(profile.options, null, 2))
  setProfileTouched(false)
  setProfileFieldErrors({})
}

function selectProfileStrategy(draft: ProfileData, overview: NativeAntiDpiOverview | null, value: string) {
  const { setProfileStrategy, setProfileOptions, setProfileFieldErrors, setProfileTouched } = draft
  const definition = overview?.strategies.find(item => item.id === value)
  if (!definition) return
  setProfileStrategy(value)
  setProfileOptions(JSON.stringify(definition.defaults, null, 2))
  setProfileFieldErrors({})
  setProfileTouched(true)
}

function readProfileOptions(profileOptions: string) {
  try {
    const value: unknown = JSON.parse(profileOptions)
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown> : null
  } catch { return null }
}

function AntiDpiProfileEditor({ standalone, draft, overview, tr, pending, canWrite, dirty, setDeleteTarget, mutate }: ControlFlags & {
  standalone: boolean; draft: ProfileData; dirty: boolean; setDeleteTarget: (target: PendingDelete) => void; mutate: Stage;
}) {
  const { editProfile, profileName, profileStrategy, profileOptions, profileTouched, profileFieldErrors, profileEditorGeneration,
    setProfileName, setProfileTouched, setProfileOptions, handleProfileDraftChange, handleProfileFieldValidity } = draft
  const selectProfile = (profile: NativeAntiDpiProfile) => selectProfileInto(draft, profile)
  const chooseStrategy = (strategy: string) => selectProfileStrategy(draft, overview, strategy)
  const resetProfile = () => restoreProfile(draft)
  const selectedKind = overview.strategies.find(item => item.id === profileStrategy)
  const parsedOptions = useMemo(() => readProfileOptions(profileOptions), [profileOptions])
  const profileOptionsValid = !!parsedOptions && Object.values(profileFieldErrors).every(Boolean) &&
    validateAntiDpiStrategyOptions(profileStrategy, parsedOptions)
  async function saveProfile() {
    if (!canWrite || !parsedOptions || !profileOptionsValid || !selectedKind || !profileName.trim() ||
        (editProfile && !profileTouched)) return
    const success = await mutate(editProfile
      ? { operation: 'anti_dpi_profile_update', name: editProfile, strategy: profileStrategy, options: parsedOptions }
      : { operation: 'anti_dpi_profile_create', name: profileName.trim(), strategy: profileStrategy, options: parsedOptions })
    if (success) resetProfile()
  }
  return <details open={standalone || overview.profiles.length === 0 || profileTouched || !!editProfile} className="min-w-0 space-y-3 rounded-md border p-3">
        <summary className="cursor-pointer text-sm font-semibold">{tr('antiDpiProfiles')}</summary>
        <div className="space-y-2 pt-2">
          {overview.profiles.length === 0 && <p className="text-xs text-muted-foreground">{tr('antiDpiNoProfiles')}</p>}
          {overview.profiles.map(profile => <div key={profile.name}
            className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
            <div className="min-w-0 break-words">{profile.name} · {overview.strategies.some(item => item.id === profile.strategy)
              ? tr(`antiDpiStrategy_${profile.strategy}`) : profile.strategy} · {profile.transport.toUpperCase()}</div>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" disabled={!canWrite || dirty}
                onClick={() => selectProfile(profile)}>{tr('antiDpiEdit')}</Button>
              <Button type="button" size="sm" variant="outline" disabled={!canWrite || dirty}
                onClick={() => setDeleteTarget({ kind: 'profile', name: profile.name })}>{tr('nativeEntryRemove')}</Button>
            </div>
          </div>)}
          <div className="grid min-w-0 gap-3 border-t pt-3 sm:grid-cols-2">
            <label className="block min-w-0 space-y-1 text-sm"><span>{tr('antiDpiProfileName')}</span>
              <Input value={profileName} disabled={!canWrite || !!editProfile}
                placeholder="tls-split" onChange={event => {
                  setProfileName(event.target.value)
                  setProfileTouched(true)
                }} /></label>
            <label className="block min-w-0 space-y-1 text-sm"><span>{tr('antiDpiStrategy')}</span>
              <Select value={profileStrategy} disabled={!canWrite} onValueChange={chooseStrategy}>
                <SelectTrigger aria-label={tr('antiDpiStrategy')}><SelectValue /></SelectTrigger>
                <SelectContent>{overview.strategies.map(item => <SelectItem key={item.id} value={item.id}>
                  {tr(`antiDpiStrategy_${item.id}`)} · {item.transport.toUpperCase()}
                </SelectItem>)}</SelectContent>
              </Select>
            </label>
            <div className="min-w-0 space-y-2 sm:col-span-2">
              <h4 className="text-sm font-medium">{tr('antiDpiOptions')}</h4>
              {parsedOptions && <BlazeCoreAntiDpiProfileOptions key={`${profileEditorGeneration}:${editProfile ?? 'new'}:${profileStrategy}`}
                strategy={profileStrategy} options={parsedOptions} strategies={overview.strategies}
                disabled={!canWrite} tr={tr}
                onChange={value => { setProfileOptions(JSON.stringify(value, null, 2)); setProfileTouched(true) }}
                onValidityChange={handleProfileFieldValidity} onDraftChange={handleProfileDraftChange} />}
            </div>
          </div>
          {parsedOptions && !profileOptionsValid && Object.values(profileFieldErrors).every(Boolean) &&
            <p role="alert" className="text-xs text-destructive">{tr('antiDpiFieldInvalid')}</p>}
          {parsedOptions === null && <p role="alert" className="text-xs text-destructive">{tr('nativeInvalidJson')}</p>}
          <p className="text-xs text-muted-foreground">{tr('antiDpiOptionsHint')}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={!canWrite || !selectedKind || !parsedOptions || !profileOptionsValid || !profileName.trim() ||
              (!!editProfile && !profileTouched)} onClick={() => void saveProfile()}>
              {tr(editProfile ? 'antiDpiUpdateProfile' : 'antiDpiAddProfile')}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={pending}
              onClick={resetProfile}>{tr('nativeDiscard')}</Button>
          </div>
        </div>
      </details>
}

type ManualData = ReturnType<typeof useDirectProfileDraft>

function AntiDpiTransportRules({ transport, overview, manualDraft, setManualDraft, tr, canWrite }: Omit<ControlFlags, 'pending'> & {
  transport: AntiDpiTransport; manualDraft: ManualData['manualDraft']; setManualDraft: ManualData['setManualDraft'];
}) {
  return <div className="min-w-0 space-y-3 rounded-md border p-3">
              <label className="block space-y-1 text-sm">
                <span>{tr(transport === 'tcp' ? 'antiDpiTcpProfile' : 'antiDpiUdpProfile')}</span>
                <Select value={manualDraft[transport] || '__none'} disabled={!canWrite}
                  onValueChange={value => setManualDraft(current => ({
                    ...current, [transport]: value === '__none' ? '' : value,
                    branches: { ...current.branches,
                      ...Object.fromEntries(protocolBranches(transport).map(branch => [branch, ''])) },
                  }))}>
                  <SelectTrigger aria-label={tr(transport === 'tcp' ? 'antiDpiTcpProfile' : 'antiDpiUdpProfile')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">{tr('antiDpiNoProfile')}</SelectItem>
                    {overview.profiles.filter(profile => profile.transport === transport).map(profile =>
                      <SelectItem key={profile.name} value={profile.name}>{profile.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </label>
              <details className="min-w-0 space-y-2 border-t pt-2">
                <summary className="cursor-pointer text-xs font-medium">
                  {tr('antiDpiProtocolRules')} · {transport.toUpperCase()}
                </summary>
                <div className="space-y-3 pt-2">
                  {protocolBranches(transport).map(branch => <label key={branch} className="block space-y-1 text-sm">
                    <span>{transport.toUpperCase()} / {branch.toUpperCase()}</span>
                    <Select value={manualDraft.branches[branch] || '__none'} disabled={!canWrite}
                      onValueChange={value => setManualDraft(current => ({
                        ...current, [transport]: '',
                        branches: { ...current.branches,
                          [branch]: value === '__none' ? '' : value as BranchChoice },
                      }))}>
                      <SelectTrigger aria-label={transport.toUpperCase() + ' / ' + branch.toUpperCase()}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none">{tr('antiDpiNoProfile')}</SelectItem>
                        <SelectItem value="pass">{tr('antiDpiActionPass')}</SelectItem>
                        <SelectItem value="reject">{tr('antiDpiActionReject')}</SelectItem>
                        {overview.profiles.filter(profile => profile.transport === transport).map(profile =>
                          <SelectItem key={profile.name} value={'profile:' + profile.name}>{profile.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </label>)}
                  <label className="block space-y-1 text-sm">
                    <span>{tr('antiDpiUnmatched')}</span>
                    <Select value={manualDraft.unmatched[transport]} disabled={!canWrite ||
                      !protocolBranches(transport).some(branch => manualDraft.branches[branch])}
                      onValueChange={value => setManualDraft(current => ({
                        ...current, unmatched: { ...current.unmatched, [transport]: value as 'pass' | 'reject' },
                      }))}>
                      <SelectTrigger aria-label={tr('antiDpiUnmatched') + ' ' + transport.toUpperCase()}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="pass">{tr('antiDpiActionPass')}</SelectItem>
                        <SelectItem value="reject">{tr('antiDpiActionReject')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                </div>
              </details>
            </div>
}

function AntiDpiManualEditor({ draft, overview, tr, canWrite, mutate }: ControlFlags & {
  draft: ManualData; mutate: Stage;
}) {
  const { manualName, setManualName, manualEditing, manualDraft, setManualDraft, manualBinding } = draft
  if (!draft.supported) return <p className="text-sm">{tr('antiDpiManualReadOnly')}</p>
  async function saveManual() {
    if (!manualBinding || !manualName.trim() || !draft.modified) return
    await mutate(manualEditing
      ? { operation: 'anti_dpi_direct_update', name: manualEditing, binding: manualBinding }
      : { operation: 'anti_dpi_direct_create', name: manualName.trim(), binding: manualBinding })
  }
  return <div className="space-y-3">
    <label className="block max-w-lg space-y-1 text-sm"><span>{tr('antiDpiDirectName')}</span>
      <Input value={manualName} placeholder="anti-dpi-01" disabled={!canWrite || !!manualEditing}
        onChange={event => setManualName(event.target.value)} />
    </label>
    <div className="grid min-w-0 gap-3 md:grid-cols-2">
      {(['tcp', 'udp'] as const).map(transport => <AntiDpiTransportRules key={transport} transport={transport} overview={overview}
        manualDraft={manualDraft} setManualDraft={setManualDraft} canWrite={canWrite} tr={tr} />)}
    </div>
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" disabled={!canWrite || !draft.modified || !manualBinding ||
        (!manualEditing && !manualName.trim())}
        onClick={() => void saveManual()}>
        {tr(manualEditing ? 'antiDpiUpdateDirect' : 'antiDpiCreateDirect')}
      </Button>
    </div>
  </div>
}

type AutomaticData = ReturnType<typeof useAutoProfileDraft>

function AntiDpiAutomaticEditor({ draft, overview, tr, pending, canWrite, inbounds, mutate }: ControlFlags & {
  draft: AutomaticData; inbounds: readonly NativeInboundRoute[]; mutate: Stage;
}) {
  const { autoInbound, setAutoInbound, autoTransport, setAutoTransport, autoTarget, setAutoTarget, autoProfiles, setAutoProfiles,
    autoFallback, setAutoFallback, resetAuto } = draft
  const autoCandidates = overview?.profiles.filter(profile => {
    const kind = overview.strategies.find(item => item.id === profile.strategy)
    return !!kind?.automatic && kind.transport === (autoTransport === 'https' ? 'tcp' : 'udp')
  }) ?? []
  const visibleInbounds = inbounds.filter(item => item.mode === 'direct' ||
    overview?.automatic.some(entry => entry.inbound === item.name))
  async function saveAutomatic() {
    if (!autoInbound || !autoTarget.trim() || !autoProfiles.length) return
    const success = await mutate({
      operation: 'anti_dpi_automatic_set', inbound: autoInbound, target: autoTarget.trim(),
      profiles: autoProfiles, transport: autoTransport,
      ...(autoFallback && autoFallback !== '__none' ? { fallback: autoFallback } : {}),
    })
    if (success) resetAuto()
  }
  return <div className="space-y-3">
    <p className="text-xs text-muted-foreground">{tr('antiDpiAutomaticHint')}</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block space-y-1 text-sm"><span>{tr('antiDpiInbound')}</span>
        <Select value={autoInbound} disabled={!canWrite || visibleInbounds.length === 0}
          onValueChange={value => { setAutoInbound(value); resetAuto() }}>
          <SelectTrigger aria-label={tr('antiDpiInbound')}><SelectValue placeholder={tr('antiDpiChoose')} /></SelectTrigger>
          <SelectContent>{visibleInbounds.map(item => <SelectItem key={item.name} value={item.name}>
            {item.name}
          </SelectItem>)}</SelectContent>
        </Select>
      </label>
      <label className="block space-y-1 text-sm"><span>{tr('antiDpiTransport')}</span>
        <Select value={autoTransport} disabled={!canWrite}
          onValueChange={value => { setAutoTransport(value as 'https' | 'http3'); setAutoProfiles([]); setAutoFallback('') }}>
          <SelectTrigger aria-label={tr('antiDpiTransport')}><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="https">TLS / TCP</SelectItem><SelectItem value="http3">HTTP/3 / QUIC</SelectItem></SelectContent>
        </Select>
      </label>
      <label className="block space-y-1 text-sm sm:col-span-2"><span>{tr('antiDpiProbeTarget')}</span>
        <Input dir="ltr" placeholder="https://owned.example/health" value={autoTarget}
          disabled={!canWrite} onChange={event => setAutoTarget(event.target.value)} /></label>
    </div>
    <div className="space-y-2">
      <p className="text-sm font-medium">{tr('antiDpiAutoCandidates')}</p>
      {autoCandidates.length === 0 && <p className="text-xs text-muted-foreground">{tr('antiDpiNoAutoCandidates')}</p>}
      {autoCandidates.map(profile => <label key={profile.name} className="flex min-w-0 cursor-pointer items-center gap-2 text-sm">
        <Checkbox checked={autoProfiles.includes(profile.name)} disabled={!canWrite ||
          !autoProfiles.includes(profile.name) && autoProfiles.length >= 4}
          onCheckedChange={checked => setAutoProfiles(current => checked
            ? [...current, profile.name] : current.filter(item => item !== profile.name))} />
        <span className="break-all">{profile.name} · {tr(`antiDpiStrategy_${profile.strategy}`)}</span>
      </label>)}
    </div>
    <label className="block max-w-lg space-y-1 text-sm"><span>{tr('antiDpiFallback')}</span>
      <Select value={autoFallback || '__none'} disabled={!canWrite} onValueChange={value => setAutoFallback(value === '__none' ? '' : value)}>
        <SelectTrigger aria-label={tr('antiDpiFallback')}><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="__none">{tr('antiDpiNoFallback')}</SelectItem>
          {autoCandidates.map(profile => <SelectItem key={profile.name} value={profile.name}>{profile.name}</SelectItem>)}
        </SelectContent>
      </Select>
    </label>
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" disabled={!canWrite || !autoInbound || !autoTarget.trim() ||
        !autoProfiles.length || autoProfiles.length > 4}
        onClick={() => void saveAutomatic()}>{tr('antiDpiSaveAutomatic')}</Button>
      <Button type="button" size="sm" variant="outline" disabled={pending}
        onClick={resetAuto}>{tr('nativeDiscard')}</Button>
    </div>
  </div>
}

const dialogTitle = { profiles: 'antiDpiCatalog', manual: 'antiDpiTitle', automatic: 'routeAntiDpiAuto' }

export function BlazeCoreAntiDpiSection(props: NativeAntiDpiProps) {
  const { t } = useTranslation()
  const { configId, revision, draftOverview, canEdit } = props
  const endpoint = `/api/core-configurations/blazecore/${configId}/anti-dpi`
  const query = useQuery({
    queryKey: [endpoint, revision], enabled: canEdit && !draftOverview, retry: false,
    queryFn: () => $fetch<NativeAntiDpiOverview>(endpoint, { retry: 0 }),
  })
  if (!canEdit) return null
  const overview = draftOverview ?? query.data
  if (overview?.revision === revision) return <AntiDpiDialog {...props} overview={overview} />
  return <CoreEditorFormDialog isDialogOpen title={t('coreEditor.blaze.' + dialogTitle[props.mode])}
    onOpenChange={open => { if (!open) props.onClose() }}>
    {query.isFetching ? <p role="status">{t('coreEditor.blaze.outboundLoading')}</p> : <>
      <p role="alert">{t(overview ? 'coreEditor.blaze.outboundStale' : 'coreEditor.blaze.antiDpiLoadError')}</p>
      {!draftOverview && <Button onClick={() => void query.refetch()}>{t('coreEditor.blaze.outboundReload')}</Button>}
    </>}
  </CoreEditorFormDialog>
}

function StrategySelection({ mode, disabled, needsProfile, setMode, tr }: {
  mode: 'manual' | 'automatic'; disabled: boolean; needsProfile: boolean;
  setMode: (value: 'manual' | 'automatic') => void; tr: Translate
}) {
  return <Tabs value={mode} onValueChange={value => setMode(value === 'automatic' ? 'automatic' : 'manual')}>
    <TabsList aria-label={tr('antiDpiTitle')} className="grid h-auto w-full grid-cols-2">
      <TabsTrigger className="h-full whitespace-normal" disabled={disabled} value="manual">{tr('antiDpiManual')}</TabsTrigger>
      <TabsTrigger className="h-full whitespace-normal" disabled={disabled} value="automatic">{tr('antiDpiAutomatic')}</TabsTrigger>
    </TabsList>
    {needsProfile && <p className="mt-2 text-muted-foreground text-xs">
      {tr(mode === 'automatic' ? 'antiDpiAutomaticHint' : 'antiDpiManualHint')}
    </p>}
  </Tabs>
}

function AntiDpiDialog({ mode: initialMode, name, onClose, overview, inbounds = [], onStage, onDirtyChange }:
  NativeAntiDpiProps & { overview: NativeAntiDpiOverview }) {
  const { t } = useTranslation()
  const tr = useCallback((key: string, values?: Record<string, number | string>) =>
    t(`coreEditor.blaze.${key}`, values), [t])
  const [pending, setPending] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<PendingDelete | null>(null)
  const [mode, setMode] = useState(initialMode)
  const profile = useAntiDpiProfileDraft()
  const manual = useDirectProfileDraft(overview, name)
  const automatic = useAutoProfileDraft()
  const dirty = profile.profileTouched || manual.modified || !!automatic.autoTarget || automatic.autoProfiles.length > 0
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false) }, [dirty, onDirtyChange])
  const canWrite = !pending

  async function mutate(change: BlazeAntiDpiChange) {
    if (!canWrite) return false
    setPending(true)
    try {
      const accepted = await onStage(change)
      if (!accepted) return false
      toast.success(tr('draftStaged'))
      if (mode === 'manual' && needsProfile && change.operation === 'anti_dpi_profile_create') {
        const transport = overview.strategies.find(item => item.id === change.strategy)?.transport
        if (transport) manual.setManualDraft(current => ({ ...current, [transport]: change.name }))
      }
      if (change.operation === 'anti_dpi_direct_create' || change.operation === 'anti_dpi_direct_update'
        || change.operation === 'anti_dpi_automatic_set') onClose()
      return true
    } finally { setPending(false) }
  }
  async function confirmDelete() {
    if (!deleteTarget) return
    const success = await mutate(deleteTarget.kind === 'profile'
      ? { operation: 'anti_dpi_profile_remove', name: deleteTarget.name }
      : { operation: 'anti_dpi_automatic_remove', inbound: deleteTarget.name })
    if (success) {
      if (deleteTarget.kind === 'profile' && profile.editProfile === deleteTarget.name) restoreProfile(profile)
      if (deleteTarget.kind === 'automatic' && automatic.autoInbound === deleteTarget.name) automatic.resetAuto()
      setDeleteTarget(null)
    }
  }

  const flags = { pending, canWrite, tr, overview }
  const needsProfile = overview.profiles.length === 0 && !name
  const profiles = <AntiDpiProfileEditor standalone={mode === 'profiles'} {...flags} draft={profile} dirty={dirty} setDeleteTarget={setDeleteTarget} mutate={mutate} />
  const title = tr(mode === 'profiles' ? 'antiDpiCatalog' : 'antiDpiTitle')
  return <CoreEditorFormDialog isDialogOpen title={title} description={name ?? title}
    initialData={false} getCurrentData={() => dirty} inlinePersistValidation={false}
    onOpenChange={open => { if (!open && !pending) onClose() }}>
    {!name && mode !== 'profiles' && <StrategySelection mode={mode} setMode={setMode} tr={tr}
      disabled={pending || dirty} needsProfile={needsProfile} />}
    {mode === 'automatic' && <AntiDpiAutomaticOverview {...flags} dirty={dirty} setDeleteTarget={setDeleteTarget} />}
    {mode === 'profiles' || needsProfile ? profiles : <>
      {mode === 'manual' && <AntiDpiManualEditor {...flags} canWrite={!pending && !profile.profileTouched} draft={manual} mutate={mutate} />}
      {mode === 'automatic' && <AntiDpiAutomaticEditor {...flags} canWrite={!pending && !profile.profileTouched} draft={automatic} inbounds={inbounds} mutate={mutate} />}
      {profiles}
    </>}
    <AlertDialog open={deleteTarget !== null} onOpenChange={open => { if (!open && !pending) setDeleteTarget(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('antiDpiDeleteTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('antiDpiDeleteDescription')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={!canWrite} onClick={event => {
          event.preventDefault()
          void confirmDelete()
        }}>{tr('nativeEntryRemove')}</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </CoreEditorFormDialog>
}
