import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { $fetch } from '@/service/http'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import type { NodeRegistration } from './node-registry-types'
import { NodeBlazeCoreNativeEditor } from './node-blazecore-native-editor'

export const BLAZE_STABLE_IMAGE = 'ghcr.io/arthurkoba/blazecore@sha256:dd39f14b937ac842ee9dc280b0d3acd541338b75897a5b50fea21eedde3b14c3'
export const BLAZE_NIGHTLY_IMAGE = 'ghcr.io/arthurkoba/blazecore@sha256:bcc5ab8a7e82f2e78172a577c3c463a28659e8505e70e26b685de3b31df40777'
export const BLAZE_RELEASE_IMAGES = {
  stable: BLAZE_STABLE_IMAGE,
  nightly: BLAZE_NIGHTLY_IMAGE,
} as const
export type BlazeReleaseSelection = keyof typeof BLAZE_RELEASE_IMAGES | 'custom'
const BLAZE_IMAGE_PREFIX = 'ghcr.io/arthurkoba/blazecore@sha256:'

export function approvedBlazeImage(image: string): boolean {
  return image.startsWith(BLAZE_IMAGE_PREFIX) && /^[0-9a-f]{64}$/.test(image.slice(BLAZE_IMAGE_PREFIX.length))
}

export function blazeReleaseImage(selection: BlazeReleaseSelection, customImage: string): string {
  return selection === 'custom' ? customImage.trim() : BLAZE_RELEASE_IMAGES[selection]
}

const PROTOCOLS = ['vless', 'vmess', 'trojan'] as const
type Protocol = typeof PROTOCOLS[number]
type Ports = Partial<Record<Protocol, number>>
type Lifecycle = { configured: boolean; generation: number; applied_generation?: number; image?: string; status?: string; error_code?: string | null }
type Profile = { configured: boolean; revision: number; applied_revision?: number; host?: string | null; preset_id?: string | null; ports: Ports; status?: string; last_error?: string | null; source_config_id?: string | null; source_config_revision?: number | null }
type Access = { group_id: number | null; generation: number | null; billing: boolean }
type Usage = { epoch: string; subscription_uuid: string; uplink: string; downlink: string; observed_at: string; lease_expires_at: string | null }
type Choices = { id: number; name: string; is_disabled: boolean }
type Preset = { id: string; name: string }
type SavedConfig = { id: string; name: string; revision: number; native_summary: { listener_count?: number } }
type Action = { path: string; body: Record<string, unknown>; title: string; description: string }

export function blazePorts(draft: Record<Protocol, string>): Ports | null {
  const entries = PROTOCOLS.filter(p => draft[p].trim() !== '').map(p => [p, Number(draft[p])] as const)
  if (entries.some(([p, port]) => !/^\d+$/.test(draft[p]) || !Number.isInteger(port) || port < 1024 || port > 65535)
      || new Set(entries.map(([, port]) => port)).size !== entries.length) return null
  return Object.fromEntries(entries)
}

export function NodeBlazeCorePanel({ node, canManage, canReadGroups, canReadPresets, canReadSettings, canBindTLS }: {
  node: NodeRegistration; canManage: boolean; canReadGroups: boolean; canReadPresets: boolean; canReadSettings: boolean; canBindTLS: boolean
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t('nodes.blazecore.' + key)
  const base = '/api/node-registry/nodes/' + node.node_uuid + '/blazecore'
  const supported = node.capabilities.includes('blazecore.private-socks.v1')
  const releaseSelectionSupported = node.capabilities.includes('blazecore.release-selection.v1')
  const nativeEditorSupported = node.capabilities.includes('blazecore.native-config')
  const managed = ['blazecore.management.v1', 'blazecore.access.v1', 'blazecore.profile.v1'].every(c => node.capabilities.includes(c))
  const [lifecycle, setLifecycle] = useState<Lifecycle | null>(null)
  const [releaseSelection, setReleaseSelection] = useState<BlazeReleaseSelection>('stable')
  const [customImage, setCustomImage] = useState('')
  const [profile, setProfile] = useState<Profile | null>(null)
  const [access, setAccess] = useState<Access | null>(null)
  const [groups, setGroups] = useState<Choices[]>([])
  const [presets, setPresets] = useState<Preset[]>([])
  const [savedConfigs, setSavedConfigs] = useState<SavedConfig[]>([])
  const [selectedSavedConfigId, setSelectedSavedConfigId] = useState('')
  const [host, setHost] = useState('')
  const [presetId, setPresetId] = useState('')
  const [groupId, setGroupId] = useState('')
  const [ports, setPorts] = useState<Record<Protocol, string>>({ vless: '', vmess: '', trojan: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [action, setAction] = useState<Action | null>(null)
  const [showUsage, setShowUsage] = useState(false)

  const refresh = useCallback(async () => {
    setBusy(true); setError(false)
    try {
      const life = await $fetch<Lifecycle>(base)
      setLifecycle(life)
      if (life.image) {
        const known = (Object.keys(BLAZE_RELEASE_IMAGES) as (keyof typeof BLAZE_RELEASE_IMAGES)[])
          .find(channel => BLAZE_RELEASE_IMAGES[channel] === life.image)
        setReleaseSelection(known ?? 'custom')
        if (!known) setCustomImage(life.image)
      }
      if (!life.configured || !supported || !managed || life.status !== 'running' ||
          life.generation !== life.applied_generation || !approvedBlazeImage(life.image ?? '')) {
        setProfile(null); setAccess(null)
        return
      }
      const [nextProfile, nextAccess, configList] = await Promise.all([
        $fetch<Profile>(base + '/profile'), $fetch<Access>(base + '/access'),
        canManage ? $fetch<{ items: SavedConfig[] }>('/api/core-configurations/blazecore').catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
      ])
      setSavedConfigs(configList.items)
      setSelectedSavedConfigId(nextProfile.source_config_id ?? '')
      setProfile(nextProfile); setAccess(nextAccess)
      setHost(nextProfile.host ?? ''); setPresetId(nextProfile.preset_id ?? '')
      setGroupId(nextAccess.group_id?.toString() ?? '')
      setPorts({ vless: nextProfile.ports.vless?.toString() ?? '', vmess: nextProfile.ports.vmess?.toString() ?? '',
        trojan: nextProfile.ports.trojan?.toString() ?? '' })
      const [groupChoices, tlsChoices] = await Promise.all([
        canReadGroups ? $fetch<{ groups: Choices[] }>('/api/groups', { query: { limit: 200 } }).then(r => r.groups).catch(() => []) : [],
        canReadPresets ? $fetch<Preset[]>('/api/tls-presets').catch(() => []) : [],
      ])
      setGroups(groupChoices); setPresets(tlsChoices)
    } catch { setError(true); setLifecycle(null); setProfile(null); setAccess(null) }
    finally { setBusy(false) }
  }, [base, canManage, canReadGroups, canReadPresets, supported, managed])
  useEffect(() => { void refresh() }, [refresh])

  async function submit() {
    if (!action || !canManage || busy) return
    setBusy(true)
    try {
      await $fetch(action.path, { method: 'PUT', body: action.body })
      toast.success(tr('queued'))
      setAction(null)
      await refresh()
    } catch {
      toast.error(tr('saveFailed'))
      setAction(null)
      await refresh()
    } finally { setBusy(false) }
  }

  const running = lifecycle?.status === 'running' && lifecycle.generation === lifecycle.applied_generation && approvedBlazeImage(lifecycle.image ?? '')
  const releaseImage = blazeReleaseImage(releaseSelection, customImage)
  const validReleaseImage = approvedBlazeImage(releaseImage)
  const releaseAllowed = releaseImage === BLAZE_STABLE_IMAGE || releaseSelectionSupported
  const parsed = blazePorts(ports)
  const canEdit = canManage && managed && running && !busy && !error && profile !== null && access !== null
  const validHost = host.length <= 253 && host.includes('.') && host.split('.').every(p => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p))
    && !/^\d+$/.test(host.slice(host.lastIndexOf('.') + 1))
  const canSave = canEdit && canBindTLS && parsed !== null && Object.keys(parsed).length > 0 && validHost && !!presetId
  const selectedSavedConfig = savedConfigs.find(item => item.id === selectedSavedConfigId)
  const selectedGroup = groupId ? Number(groupId) : null
  const validGroup = selectedGroup === null || (Number.isSafeInteger(selectedGroup) && selectedGroup > 0
    && groups.some(g => g.id === selectedGroup && !g.is_disabled))
  const ask = (path: string, body: Record<string, unknown>, title: string, description: string) =>
    setAction({ path, body, title: tr(title), description: tr(description) + (path === base && body.action === 'deploy' ? '\n' + String(body.image) : '') })
  const selectClass = 'border-input bg-background min-h-10 w-full min-w-0 rounded-md border px-3 text-sm'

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
    {lifecycle && <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{tr(lifecycle.status ?? 'unconfigured')}</Badge>
        {lifecycle.configured && <span className="text-xs text-muted-foreground">{tr('generation')}: {lifecycle.applied_generation ?? 0}/{lifecycle.generation}</span>}
      </div>
      {lifecycle.error_code && <p className="break-all text-xs text-destructive">{lifecycle.error_code}</p>}
      {canManage && supported && <div className="space-y-2">
        <label className="block space-y-1 text-sm">
          <span>{tr('releaseChannel')}</span>
          <Select value={releaseSelection} onValueChange={value => setReleaseSelection(value as BlazeReleaseSelection)} disabled={busy || error}>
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
          <Input value={customImage} onChange={event => setCustomImage(event.target.value)} placeholder={BLAZE_IMAGE_PREFIX + '…'} spellCheck={false} autoComplete="off" disabled={busy || error} />
        </label>}
        <p className="break-all text-xs text-muted-foreground">{releaseSelection === 'custom' ? tr('customImageWarning') : releaseImage}</p>
        <p className="text-xs text-muted-foreground">{tr('releaseSwitchWarning')}</p>
        {!releaseAllowed && <p role="status" className="text-sm text-destructive">{tr('releaseUnsupported')}</p>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy || error || !managed || !validReleaseImage || !releaseAllowed || (lifecycle.configured && lifecycle.status !== 'stopped')}
            onClick={() => ask(base, { action: 'deploy', expected_generation: lifecycle.generation, image: releaseImage }, 'deploy', 'deployWarning')}>{tr('deploy')}</Button>
        <Button size="sm" variant="outline" disabled={busy || error || !lifecycle.configured || lifecycle.status === 'stopped'}
          onClick={() => ask(base, { action: 'stop', expected_generation: lifecycle.generation }, 'stop', 'stopWarning')}>{tr('stop')}</Button>
        </div>
      </div>}
    </div>}
    {managed && supported && lifecycle && !running && <p className="text-sm text-muted-foreground">{t('nodes.eventTable.coreNotRunning')}</p>}
    {running && managed && profile && access && lifecycle && <div className="space-y-4">
      <section className="space-y-3 border-t pt-4">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">{tr('profileTitle')}</h3>
          <p className="text-xs text-muted-foreground">{tr('profileDescription')}</p>
        </div>
        <p className="text-sm">{tr('revision')}: {profile.applied_revision ?? 0}/{profile.revision} · {tr(profile.status ?? 'unconfigured')}</p>
        {profile.last_error && <p className="break-all text-xs text-destructive">{profile.last_error}</p>}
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
      <section className="space-y-3 border-t pt-4" aria-label="Назначение сохранённой конфигурации">
        <h3 className="text-sm font-semibold">Конфигурация ядра</h3>
        <p className="text-xs text-muted-foreground">Выберите сохранённый документ BlazeCore из каталога. Применение отдельно от сохранения и требует подтверждения.</p>
        {profile.source_config_id && <p className="text-xs text-muted-foreground">Источник: {savedConfigs.find(item => item.id === profile.source_config_id)?.name ?? 'Сохранённая конфигурация'} · v{profile.source_config_revision ?? '?'}</p>}
        <label className="block space-y-1 text-sm"><span>Сохранённая конфигурация</span>
          <select className={selectClass} value={selectedSavedConfigId} onChange={event => setSelectedSavedConfigId(event.target.value)} disabled={!canEdit}>
            <option value="">Выберите конфигурацию из каталога</option>
            {savedConfigs.map(item => <option key={item.id} value={item.id}>{item.name} · v{item.revision}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <Link className="inline-flex h-9 items-center rounded-md border px-3 text-sm hover:bg-muted" to="/nodes/cores?engine=blazecore">Открыть каталог</Link>
          <Button size="sm" disabled={!canEdit || !selectedSavedConfig || profile.status === 'pending'}
            onClick={() => {
              if (!selectedSavedConfig || !lifecycle) return
              setAction({
                path: `/api/core-configurations/blazecore/${selectedSavedConfig.id}/assign`,
                body: { node_uuid: node.node_uuid, expected_generation: lifecycle.generation,
                  expected_profile_revision: profile.revision, expected_config_revision: selectedSavedConfig.revision },
                title: 'Применить сохранённую конфигурацию?',
                description: `Будет запрошено применение «${selectedSavedConfig.name}» v${selectedSavedConfig.revision} на этом сервере. Текущий профиль изменится после проверки Node.`,
              })
            }}>Назначить и применить</Button>
        </div>
      </section>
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
    </div>}
    {nativeEditorSupported && running && managed && profile && canManage && canBindTLS && lifecycle &&
      <NodeBlazeCoreNativeEditor base={base} generation={lifecycle.generation} revision={profile.revision}
        disabled={busy || error || profile.status === 'pending'} onApplied={refresh} />}
    {lifecycle?.configured && <div className="rounded-md border">
      <Button type="button" variant="ghost" className="w-full justify-between px-3 text-sm" aria-expanded={showUsage}
        onClick={() => setShowUsage(value => !value)}>{t('nodes.eventTable.traffic')} <span aria-hidden>{showUsage ? '−' : '+'}</span></Button>
      {showUsage && <BlazeUsageHistory base={base} canReadSettings={canReadSettings} />}
    </div>}
    <AlertDialog open={action !== null} onOpenChange={open => { if (!open && !busy) setAction(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{action?.title}</AlertDialogTitle><AlertDialogDescription>{action?.description}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel disabled={busy}>{tr('cancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={e => { e.preventDefault(); void submit() }}>{tr('confirm')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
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
