import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { BlazeCoreAntiDpiProfileOptions } from './anti-dpi-profile-options'
import { validateAntiDpiStrategyOptions } from '../../lib/blaze-anti-dpi-validation'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { $fetch } from '@/shared/api/http'
import type { BlazeAntiDpiChange } from '../../lib/blaze-document-draft'
import type { NativeInboundRoute } from './routing-links'
import { buildManualBinding, emptyManualBindingDraft, parseManualBinding, protocolBranches,
  type BranchChoice, type NativeManualBinding } from '../../lib/native-anti-dpi-binding'

type Transport = 'tcp' | 'udp'
type Strategy = { id: string; transport: Transport; defaults: Record<string, unknown>; automatic: boolean }
type Profile = { name: string; strategy: string; transport: Transport | 'unknown'; options: Record<string, unknown> }
type Automatic = { inbound: string; transport: 'https' | 'http3'; profiles: string[] }
export type NativeAntiDpiOverview = {
  revision: number
  profiles: Profile[]
  manual: Array<{ name: string; profile: string; editable: boolean; binding: NativeManualBinding | null }>
  automatic: Automatic[]
  strategies: Strategy[]
  requires_manual_node_apply: true
}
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

function useDirectProfileDraft() {
  const [manualName, setManualName] = useState('')
  const [manualEditing, setManualEditing] = useState<string | null>(null)
  const [manualDraft, setManualDraft] = useState(emptyManualBindingDraft)
  const manualBinding = useMemo(() => buildManualBinding(manualDraft), [manualDraft])
  return { manualName, setManualName, manualEditing, setManualEditing, manualDraft, setManualDraft, manualBinding }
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

type OverviewRequest = {
  canEdit: boolean; endpoint: string; seq: RefObject<number>;
  setLoading: (state: boolean) => void; setError: (state: boolean) => void; setSavedOverview: (data: NativeAntiDpiOverview | null) => void;
}

async function fetchAntiDpiOverview({ canEdit, endpoint, seq, setLoading, setError, setSavedOverview }: OverviewRequest) {
  if (!canEdit) return
  const request = ++seq.current
  setLoading(true)
  setError(false)
  try {
    const next = await $fetch<NativeAntiDpiOverview>(endpoint, { retry: 0 })
    if (request === seq.current) setSavedOverview(next)
  } catch {
    if (request === seq.current) { setError(true); setSavedOverview(null) }
  } finally { if (request === seq.current) setLoading(false) }
}

function useAntiDpiOverview(canEdit: boolean, configId: string, revision: number) {
  const endpoint = `/api/core-configurations/blazecore/${configId}/anti-dpi`
  const seq = useRef(0)
  const [savedOverview, setSavedOverview] = useState<NativeAntiDpiOverview | null>(null)
  const [loading, setLoading] = useState(canEdit)
  const [error, setError] = useState(false)
  const refresh = useCallback(() => fetchAntiDpiOverview({ canEdit, endpoint, seq, setLoading, setError, setSavedOverview }), [canEdit, endpoint])
  useEffect(() => { void refresh(); return () => { seq.current += 1 } }, [refresh, revision])
  return { savedOverview, loading, error, refresh }
}

type NativeAntiDpiProps = {
  configId: string
  revision: number
  canEdit: boolean
  inbounds: readonly NativeInboundRoute[]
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

function selectProfileInto(draft: ProfileData, profile: Profile) {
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

function AntiDpiProfileEditor({ draft, overview, tr, pending, canWrite, dirty, setDeleteTarget, mutate }: ControlFlags & {
  draft: ProfileData; dirty: boolean; setDeleteTarget: (target: PendingDelete) => void; mutate: Stage;
}) {
  const { editProfile, profileName, profileStrategy, profileOptions, profileTouched, profileFieldErrors, profileEditorGeneration,
    setProfileName, setProfileTouched, setProfileOptions, handleProfileDraftChange, handleProfileFieldValidity } = draft
  const selectProfile = (profile: Profile) => selectProfileInto(draft, profile)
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
  return <details className="min-w-0 space-y-3 rounded-md border p-3">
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
  transport: Transport; manualDraft: ManualData['manualDraft']; setManualDraft: ManualData['setManualDraft'];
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

function AntiDpiManualEditor({ draft, overview, tr, pending, canWrite, dirty, mutate }: ControlFlags & {
  draft: ManualData; dirty: boolean; mutate: Stage;
}) {
  const { manualName, setManualName, manualEditing, setManualEditing, manualDraft, setManualDraft, manualBinding } = draft
  function resetManual() {
    setManualName('')
    setManualEditing(null)
    setManualDraft(emptyManualBindingDraft())
  }
  function selectManual(item: NativeAntiDpiOverview['manual'][number]) {
    if (!item.editable || !item.binding || !overview) return
    const parsed = parseManualBinding(item.binding, overview.profiles)
    if (!parsed) return
    setManualEditing(item.name)
    setManualName(item.name)
    setManualDraft(parsed)
  }
  async function saveManual() {
    if (!manualBinding || (!manualEditing && !manualName.trim())) return
    if (await mutate(manualEditing
      ? { operation: 'anti_dpi_direct_update', name: manualEditing, binding: manualBinding }
      : { operation: 'anti_dpi_direct_create', name: manualName.trim(), binding: manualBinding })) resetManual()
  }
  return <details className="min-w-0 space-y-3 rounded-md border p-3">
        <summary className="cursor-pointer text-sm font-semibold">{tr('antiDpiManual')}</summary>
        <div className="space-y-3 pt-2">
          <p className="text-xs text-muted-foreground">{tr('antiDpiManualHint')}</p>
          {overview.manual.map(item => <div key={item.name}
            className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
            <div className="min-w-0 space-y-1">
              <span className="block break-all font-medium">{item.name}</span>
              <span className="block break-words text-xs text-muted-foreground">{item.profile}</span>
              {!item.editable && <span className="block text-xs text-muted-foreground">{tr('antiDpiManualReadOnly')}</span>}
            </div>
            {item.editable && <Button type="button" size="sm" variant="outline" disabled={!canWrite || dirty}
              onClick={() => selectManual(item)}>{tr('antiDpiEditDirect')}</Button>}
          </div>)}
          <label className="block max-w-lg space-y-1 text-sm"><span>{tr('antiDpiDirectName')}</span>
            <Input value={manualName} placeholder="direct-tls-split" disabled={!canWrite || !!manualEditing}
              onChange={event => setManualName(event.target.value)} />
          </label>
          <div className="grid min-w-0 gap-3 md:grid-cols-2">
            {(['tcp', 'udp'] as const).map(transport => <AntiDpiTransportRules key={transport} transport={transport} overview={overview}
              manualDraft={manualDraft} setManualDraft={setManualDraft} canWrite={canWrite} tr={tr} />)}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={!canWrite || !manualBinding ||
              (!manualEditing && !manualName.trim())}
              onClick={() => void saveManual()}>
              {tr(manualEditing ? 'antiDpiUpdateDirect' : 'antiDpiCreateDirect')}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={pending}
              onClick={resetManual}>{tr('nativeDiscard')}</Button>
          </div>
        </div>
      </details>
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
  return <details className="min-w-0 space-y-3 rounded-md border p-3">
        <summary className="cursor-pointer text-sm font-semibold">{tr('antiDpiAutomatic')}</summary>
        <div className="space-y-3 pt-2">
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
      </details>
}

function antiDpiIsDirty(profile: ProfileData, manual: ManualData, automatic: AutomaticData) {
  return profile.profileTouched || !!manual.manualName || manual.manualEditing !== null || manual.manualBinding !== null ||
    !!automatic.autoTarget || automatic.autoProfiles.length > 0
}

function antiDpiCanWrite(flags: { canEdit: boolean; pending: boolean; loading: boolean; error: boolean; draftOverview: NativeAntiDpiOverview | null;
  overview: NativeAntiDpiOverview | null; revision: number }) {
  const { canEdit, pending, loading, error, draftOverview, overview, revision } = flags
  return canEdit && !pending && (!loading || !!draftOverview) && (!error || !!draftOverview) && overview?.revision === revision
}


/** Native metadata only; actual binary support is confirmed only at explicit Node apply. */
export function BlazeCoreAntiDpiSection({ configId, revision, canEdit, inbounds, draftOverview,
  onStage, onDirtyChange }: NativeAntiDpiProps) {
  const { t } = useTranslation()
  const tr = useCallback((key: string, values?: Record<string, number | string>) =>
    t(`coreEditor.blaze.${key}`, values), [t])
  const { savedOverview, loading, error, refresh } = useAntiDpiOverview(canEdit, configId, revision)
  const overview = draftOverview ?? savedOverview
  const [pending, setPending] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<PendingDelete | null>(null)
  const profile = useAntiDpiProfileDraft()
  const manual = useDirectProfileDraft()
  const automatic = useAutoProfileDraft()
  const dirty = antiDpiIsDirty(profile, manual, automatic)
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false) }, [dirty, onDirtyChange])
  const canWrite = antiDpiCanWrite({ canEdit, pending, loading, error, draftOverview, overview, revision })

  async function mutate(change: BlazeAntiDpiChange) {
    if (!canWrite) return false
    setPending(true)
    try {
      const accepted = await onStage(change)
      if (accepted) toast.success(tr('draftStaged'))
      return accepted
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

  const flags = { pending, canWrite, tr }
  if (!canEdit) return null
  return <section className="min-w-0 space-y-3 border-t pt-4" aria-label={tr('antiDpiTitle')}>
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <div className="space-y-1">
        <h3 className="text-base font-semibold">{tr('antiDpiTitle')}</h3>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={pending || loading || dirty}
        onClick={() => void refresh()}>{tr('outboundReload')}</Button>
    </div>
    {loading && !draftOverview && <p role="status" className="text-xs text-muted-foreground">{tr('outboundLoading')}</p>}
    {error && !draftOverview && <p role="alert" className="text-sm text-destructive">{tr('antiDpiLoadError')}</p>}
    {overview?.revision !== revision && overview && <p role="alert" className="text-xs text-destructive">{tr('outboundStale')}</p>}
    {overview && (!loading || !!draftOverview) && (!error || !!draftOverview) && <>
      <AntiDpiAutomaticOverview {...flags} overview={overview} dirty={dirty} setDeleteTarget={setDeleteTarget} />
      <AntiDpiProfileEditor {...flags} overview={overview} draft={profile} dirty={dirty} setDeleteTarget={setDeleteTarget} mutate={mutate} />
      <AntiDpiManualEditor {...flags} overview={overview} draft={manual} dirty={dirty} mutate={mutate} />
      <AntiDpiAutomaticEditor {...flags} overview={overview} draft={automatic} inbounds={inbounds} mutate={mutate} />
      <p className="text-xs text-muted-foreground">{tr('antiDpiApplyWarning')}</p>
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
  </section>
}

