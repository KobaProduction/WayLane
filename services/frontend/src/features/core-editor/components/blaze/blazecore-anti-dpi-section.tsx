import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { BlazeCoreAntiDpiProfileOptions } from './anti-dpi-profile-options'
import { validateAntiDpiStrategyOptions } from '../../kit/blaze-anti-dpi-validation'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { $fetch } from '@/service/http'
import type { NativeInboundRoute } from './routing-links'
import { buildManualBinding, emptyManualBindingDraft, parseManualBinding, protocolBranches,
  type BranchChoice, type NativeManualBinding } from '../../kit/native-anti-dpi-binding'

type Transport = 'tcp' | 'udp'
type Strategy = { id: string; transport: Transport; defaults: Record<string, unknown>; automatic: boolean }
type Profile = { name: string; strategy: string; transport: Transport | 'unknown'; options: Record<string, unknown> }
type Automatic = { inbound: string; transport: 'https' | 'http3'; profiles: string[] }
type Overview = {
  revision: number
  profiles: Profile[]
  manual: Array<{ name: string; profile: string; editable: boolean; binding: NativeManualBinding | null }>
  automatic: Automatic[]
  strategies: Strategy[]
  requires_manual_node_apply: true
}
type PendingDelete = { kind: 'profile' | 'automatic'; name: string }

/** Anti-DPI is a Direct-outbound/rule adapter, not an Xray finalMask variant.
 * The editor never downloads the original native rules, probe URLs or keys.
 * Actual binary support is confirmed only at explicit Node apply. */
export function BlazeCoreAntiDpiSection({ configId, revision, canEdit, inbounds,
  onSaved, onDirtyChange }: {
  configId: string
  revision: number
  canEdit: boolean
  inbounds: readonly NativeInboundRoute[]
  onSaved: () => void
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = useCallback((key: string, values?: Record<string, number | string>) =>
    t(`coreEditor.blaze.${key}`, values), [t])
  const endpoint = `/api/core-configurations/blazecore/${configId}/anti-dpi`
  const seq = useRef(0)
  const [overview, setOverview] = useState<Overview | null>(null)
  const [loading, setLoading] = useState(canEdit)
  const [error, setError] = useState(false)
  const [pending, setPending] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<PendingDelete | null>(null)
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
  const [manualName, setManualName] = useState('')
  const [manualEditing, setManualEditing] = useState<string | null>(null)
  const [manualDraft, setManualDraft] = useState(emptyManualBindingDraft)
  const [autoInbound, setAutoInbound] = useState('')
  const [autoTransport, setAutoTransport] = useState<'https' | 'http3'>('https')
  const [autoTarget, setAutoTarget] = useState('')
  const [autoProfiles, setAutoProfiles] = useState<string[]>([])
  const [autoFallback, setAutoFallback] = useState('')

  const manualBinding = useMemo(() => buildManualBinding(manualDraft), [manualDraft])
  const dirty = profileTouched || !!manualName || manualEditing !== null || manualBinding !== null ||
    !!autoTarget || autoProfiles.length > 0
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false) }, [dirty, onDirtyChange])

  const refresh = useCallback(async () => {
    if (!canEdit) return
    const request = ++seq.current
    setLoading(true)
    setError(false)
    try {
      const next = await $fetch<Overview>(endpoint, { retry: 0 })
      if (request === seq.current) setOverview(next)
    } catch {
      if (request === seq.current) { setError(true); setOverview(null) }
    } finally { if (request === seq.current) setLoading(false) }
  }, [canEdit, endpoint])
  useEffect(() => { void refresh(); return () => { seq.current += 1 } }, [refresh, revision])

  const canWrite = canEdit && !pending && !loading && !error && overview?.revision === revision
  const selectedKind = overview?.strategies.find(item => item.id === profileStrategy)
  const parsedOptions = useMemo(() => {
    try {
      const value: unknown = JSON.parse(profileOptions)
      return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown> : null
    } catch { return null }
  }, [profileOptions])
  const profileOptionsValid = !!parsedOptions && Object.values(profileFieldErrors).every(Boolean) &&
    validateAntiDpiStrategyOptions(profileStrategy, parsedOptions)
  const autoCandidates = overview?.profiles.filter(profile => {
    const kind = overview.strategies.find(item => item.id === profile.strategy)
    return !!kind?.automatic && kind.transport === (autoTransport === 'https' ? 'tcp' : 'udp')
  }) ?? []
  const visibleInbounds = inbounds.filter(item => item.mode === 'direct' ||
    overview?.automatic.some(entry => entry.inbound === item.name))

  function resetProfile() {
    setProfileEditorGeneration(current => current + 1)
    setEditProfile(null)
    setProfileName('')
    setProfileStrategy('tls_record_split')
    setProfileOptions(JSON.stringify({ record_split_offsets: [4] }, null, 2))
    setProfileTouched(false)
    setProfileFieldErrors({})
  }
  function selectProfile(profile: Profile) {
    setEditProfile(profile.name)
    setProfileName(profile.name)
    setProfileStrategy(profile.strategy)
    setProfileOptions(JSON.stringify(profile.options, null, 2))
    setProfileTouched(false)
    setProfileFieldErrors({})
  }
  function chooseStrategy(value: string) {
    const definition = overview?.strategies.find(item => item.id === value)
    if (!definition) return
    setProfileStrategy(value)
    setProfileOptions(JSON.stringify(definition.defaults, null, 2))
    setProfileFieldErrors({})
    setProfileTouched(true)
  }
  function resetAuto() {
    setAutoTarget('')
    setAutoProfiles([])
    setAutoFallback('')
  }

  async function mutate(url: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: Record<string, unknown>) {
    if (!canWrite) return false
    setPending(true)
    try {
      await $fetch(url, { method, ...(body ? { body: { expected_revision: revision, ...body } } : {}) })
      toast.success(tr('antiDpiSaved'))
      onSaved()
      return true
    } catch (reason) {
      toast.error((reason as { status?: number }).status === 409
        ? tr('nativeConflict') : tr('antiDpiFailed'))
      return false
    } finally { setPending(false) }
  }

  async function saveProfile() {
    if (!canWrite || !parsedOptions || !profileOptionsValid || !selectedKind || !profileName.trim() ||
        (editProfile && !profileTouched)) return
    const success = await mutate(
      editProfile ? `${endpoint}/profiles/${encodeURIComponent(editProfile)}` : `${endpoint}/profiles`,
      editProfile ? 'PUT' : 'POST',
      editProfile
        ? { strategy: profileStrategy, options: parsedOptions }
        : { name: profileName.trim(), strategy: profileStrategy, options: parsedOptions },
    )
    if (success) resetProfile()
  }

  function resetManual() {
    setManualName('')
    setManualEditing(null)
    setManualDraft(emptyManualBindingDraft())
  }
  function selectManual(item: Overview['manual'][number]) {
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
      ? `${endpoint}/direct/${encodeURIComponent(manualEditing)}` : `${endpoint}/direct`,
      manualEditing ? 'PATCH' : 'POST', manualEditing
        ? { binding: manualBinding } : { name: manualName.trim(), binding: manualBinding })) resetManual()
  }

  async function saveAutomatic() {
    if (!autoInbound || !autoTarget.trim() || !autoProfiles.length) return
    const success = await mutate(`${endpoint}/automatic/${encodeURIComponent(autoInbound)}`, 'PUT', {
      target: autoTarget.trim(), profiles: autoProfiles, transport: autoTransport,
      ...(autoFallback && autoFallback !== '__none' ? { fallback: autoFallback } : {}),
    })
    if (success) resetAuto()
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    const url = deleteTarget.kind === 'profile'
      ? `${endpoint}/profiles/${encodeURIComponent(deleteTarget.name)}`
      : `${endpoint}/automatic/${encodeURIComponent(deleteTarget.name)}`
    const success = await mutate(`${url}?expected_revision=${revision}`, 'DELETE')
    if (success) {
      if (deleteTarget.kind === 'profile' && editProfile === deleteTarget.name) resetProfile()
      if (deleteTarget.kind === 'automatic' && autoInbound === deleteTarget.name) resetAuto()
      setDeleteTarget(null)
    }
  }

  if (!canEdit) return null
  return <section className="min-w-0 space-y-3 border-t pt-4" aria-label={tr('antiDpiTitle')}>
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <div className="space-y-1">
        <h3 className="text-base font-semibold">{tr('antiDpiTitle')}</h3>
        <p className="max-w-3xl text-sm text-muted-foreground">{tr('antiDpiDescription')}</p>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={pending || loading || dirty}
        onClick={() => void refresh()}>{tr('outboundReload')}</Button>
    </div>
    {loading && <p role="status" className="text-xs text-muted-foreground">{tr('outboundLoading')}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{tr('antiDpiLoadError')}</p>}
    {overview?.revision !== revision && overview && <p role="alert" className="text-xs text-destructive">{tr('outboundStale')}</p>}
    {overview && !loading && !error && <>
      {overview.automatic.length > 0 && <div className="min-w-0 space-y-2 rounded-md border p-3">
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
      </div>}
      <details className="min-w-0 space-y-3 rounded-md border p-3" open>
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
      <details className="min-w-0 space-y-3 rounded-md border p-3">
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
            {(['tcp', 'udp'] as const).map(transport => <div key={transport} className="min-w-0 space-y-3 rounded-md border p-3">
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
            </div>)}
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
      <details className="min-w-0 space-y-3 rounded-md border p-3">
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
