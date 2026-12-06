import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useBeforeUnload, useBlocker, useSearchParams, type BlockerFunction } from 'react-router'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { generateRealityKeyPair, generateRealityShortId } from '@/lib/xray-generation'
import { $fetch } from '@/service/http'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { MoreVertical, Plus, Search, ArrowLeft, RefreshCw } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import {
  hasNewPresetMaterial, newPresetFields, presetDraftChanged, presetPublicInfo, safeExistingPresetFields,
  validCorePresetKind, validCorePresetTab, groupPresetBindings, searchPresets, findTargetBinding, presetRevisionConflict,
} from './core-preset-workspace'
import type { CorePresetKind, CorePresetTab, CorePresetBinding } from './core-preset-workspace'

type Preset = { id: string; name: string; kind: CorePresetKind; data: Record<string, unknown>; revision: number }
type CoreTarget = { core_id: number; core_name: string; inbounds: Array<{ tag: string; protocol: string; security: string }> }
type Binding = CorePresetBinding
const endpoint = '/api/core-presets'
const displayKind: Record<CorePresetKind, string> = { reality: 'REALITY', vless: 'VLESS Encryption', routing: 'Routing' }

function requestErrorKey(error: unknown): string {
  const value = error as { status?: number }
  if (value?.status === 409) return 'errorConflict'
  if (value?.status === 422) return 'errorInvalid'
  return 'errorGeneral'
}

export function CorePresetsPanel({ canCreate, canUpdate, canDelete, canReadNodes }: {
  canCreate: boolean; canUpdate: boolean; canDelete: boolean; canReadNodes: boolean
}) {
  const { t } = useTranslation()
  const tx = (key: string) => t(`nodes.presets.workspace.${key}`)
  const [params, setParams] = useSearchParams()
  const kind = validCorePresetKind(params.get('kind') ?? params.get('presets'))
  const tab = validCorePresetTab(params.get('tab'))
  const selectedId = params.get('preset') ?? ''
  const [presets, setPresets] = useState<Preset[]>([])
  const [cores, setCores] = useState<CoreTarget[]>([])
  const [bindings, setBindings] = useState<Binding[]>([])
  const [name, setName] = useState('')
  const [fields, setFields] = useState<Record<string, string>>(() => newPresetFields(kind))
  const [selectedCore, setSelectedCore] = useState('')
  const [selectedInbound, setSelectedInbound] = useState('')
  const [busy, setBusy] = useState(false)
  const [pendingDiscard, setPendingDiscard] = useState<(() => void) | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [search, setSearch] = useState('')
  const [draftBaseline, setDraftBaseline] = useState<{ kind: CorePresetKind; id: string; preset?: Preset } | null>(null)
  const busyRef = useRef(false)
  const navigationAllowed = useRef(false)
  const loadSequence = useRef(0)
  const usageSection = useRef<HTMLElement | null>(null)

  const load = useCallback(async () => {
    const request = ++loadSequence.current
    setLoading(true)
    try {
      const [items, targets, attached] = await Promise.all([
        $fetch<Preset[]>(endpoint, { retry: 0, timeout: 15000 }),
        $fetch<CoreTarget[]>(endpoint + '/targets', { retry: 0, timeout: 15000 }),
        $fetch<Binding[]>(endpoint + '/bindings', { retry: 0, timeout: 15000 }),
      ])
      if (request !== loadSequence.current) return
      setPresets(items)
      setCores(targets)
      setBindings(attached)
      setLoadError('')
    } catch (error) {
      if (request === loadSequence.current) setLoadError(requestErrorKey(error))
    } finally {
      if (request === loadSequence.current) setLoading(false)
    }
  }, [])
  useEffect(() => { void load() }, [load])

  const selected = presets.find(item => item.id === selectedId && item.kind === kind)
  const ready = !loading && !loadError
  const filtered = presets.filter(item => item.kind === kind)
  const visiblePresets = searchPresets(filtered, search)
  const presetBindings = bindings.filter(binding => binding.preset_id === selected?.id)
  const groupedBindings = groupPresetBindings(presetBindings)
  const matchesDraft = draftBaseline?.kind === kind && draftBaseline.id === selectedId
  const dirty = !!draftBaseline && presetDraftChanged(draftBaseline.kind, name, fields, draftBaseline.preset)
  const revisionConflict = !!matchesDraft && presetRevisionConflict(draftBaseline?.preset, selected, dirty)
  const missingPreset = ready && !!selectedId && !selected
  const canAct = ready && !busy && !revisionConflict && !missingPreset && (!selectedId || (matchesDraft && selected?.revision === draftBaseline?.preset?.revision))
  const availableInbounds = useMemo(() => {
    const target = cores.find(core => String(core.core_id) === selectedCore)
    if (!target) return []
    if (kind === 'routing') return [{ tag: '__routing__', protocol: 'routing', security: '' }]
    return (target.inbounds ?? []).filter(item => kind === 'vless' ? item.protocol === 'vless' : item.security === 'reality')
  }, [kind, cores, selectedCore])
  const targetBinding = findTargetBinding(bindings, kind, Number(selectedCore), selectedInbound)
  const replacingBinding = !!targetBinding && targetBinding.preset_id !== selectedId
  const bindingValid = !!selected && availableInbounds.some(item => item.tag === selectedInbound) && targetBinding?.preset_id !== selected.id

  useEffect(() => {
    if (ready && selectedId && tab === 'bindings') usageSection.current?.scrollIntoView({ block: 'nearest' })
  }, [ready, selectedId, tab])

  const hydrateDraft = useCallback((typ: CorePresetKind, preset?: Preset) => {
    setDraftBaseline({ kind: typ, id: preset?.id ?? '', preset })
    setName(preset?.name ?? '')
    setFields(preset ? safeExistingPresetFields(typ, preset.data) : newPresetFields(typ))
  }, [])

  useEffect(() => {
    setSelectedCore('')
    setSelectedInbound('')
  }, [kind, selectedId])

  useEffect(() => {
    if (!ready || busy || (selectedId && !selected)) return
    if (!matchesDraft || (!dirty && selected?.revision !== draftBaseline?.preset?.revision)) {
      hydrateDraft(kind, selected)
    }
  }, [ready, busy, selected, selectedId, kind, dirty, matchesDraft, draftBaseline, hydrateDraft])

  // Browser back, sidebar navigation and external deep links must not erase a
  // draft that contains new secret material. Deliberate internal transitions
  // pass through the same confirmation below before changing the URL.
  const blocker = useBlocker(useCallback<BlockerFunction>(({ currentLocation, nextLocation }) =>
    !navigationAllowed.current && (dirty || busyRef.current) &&
    (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search), [dirty]))
  useBeforeUnload(useCallback(event => {
    if (dirty || busyRef.current) {
      event.preventDefault()
      event.returnValue = ''
    }
  }, [dirty]))

  function navigate(next: CorePresetTab, id = selectedId, typ = kind) {
    const query = new URLSearchParams()
    query.set('kind', typ)
    if (next !== 'catalog') query.set('tab', next)
    if (id) query.set('preset', id)
    navigationAllowed.current = true
    try { setParams(query) } finally { navigationAllowed.current = false }
  }

  function confirmDiscardFor(change: () => void) {
    if (busyRef.current) return
    if (dirty) setPendingDiscard(() => change)
    else change()
  }

  function chooseKind(next: CorePresetKind) {
    hydrateDraft(next)
    setSearch('')
    setSelectedCore('');setSelectedInbound('')
    navigate('catalog', '', next)
  }

  function startNew() {
    hydrateDraft(kind)
    setSelectedCore('');setSelectedInbound('')
    navigate('editor', '')
  }

  function selectPreset(preset: Preset, next: CorePresetTab = 'details') {
    hydrateDraft(preset.kind, preset)
    setSelectedCore('');setSelectedInbound('')
    navigate(next, preset.id, preset.kind)
  }

  function returnToCatalog() {
    confirmDiscardFor(() => {
      hydrateDraft(kind)
      setSelectedCore('');setSelectedInbound('')
      navigate('catalog', '')
    })
  }

  function cancelEditor() {
    confirmDiscardFor(() => {
      hydrateDraft(kind, selected)
      navigate(selected ? 'details' : 'catalog', selected?.id ?? '')
    })
  }

  async function execute(task: () => Promise<void>) {
    if (!canAct || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try { await task() } catch (error) {
      toast.error(tx(requestErrorKey(error)))
      if (requestErrorKey(error) === 'errorConflict') await load()
    }
    finally { busyRef.current = false; setBusy(false) }
  }

  function parseData(): Record<string, unknown> {
    if (kind === 'routing') return { routing: JSON.parse(fields.routing) }
    if (kind === 'vless') return { decryption: fields.decryption.trim(), encryption: fields.encryption.trim() }
    return {
      private_key: fields.private_key.trim(),
      public_key: fields.public_key?.trim() || undefined,
      short_ids: (fields.short_ids || '').split(',').map(value => value.trim()).filter(Boolean),
      mldsa65_seed: fields.mldsa65_seed?.trim() || undefined,
      mldsa65_verify: fields.mldsa65_verify?.trim() || undefined,
    }
  }

  function saveMaterial() {
    if (!matchesDraft || (selected ? !canUpdate : !canCreate) || (selectedId && !selected) || !name.trim() || !hasNewPresetMaterial(kind, fields)) return
    void execute(async () => {
      const previous = selected
      const result = await $fetch<{ id: string; affected_core_ids?: number[] }>(previous ? endpoint + '/' + previous.id : endpoint, {
        method: previous ? 'PUT' : 'POST',
        body: { name: name.trim(), kind, data: parseData(), ...(previous ? { expected_revision: draftBaseline?.preset?.revision } : {}) },
      })
      toast.success(previous ? tx('rotated') : tx('created'))
      // Never keep secrets from an accepted request in the UI after the save.
      hydrateDraft(kind)
      await load()
      navigate('details', result.id)
    })
  }

  function renamePreset() {
    if (!canUpdate || !matchesDraft || !selected || !name.trim() || name.trim() === selected.name) return
    void execute(async () => {
      await $fetch(endpoint + '/' + selected.id + '/name', {
        method: 'PATCH', body: { name: name.trim(), expected_revision: draftBaseline?.preset?.revision },
      })
      toast.success(tx('renamed'))
      hydrateDraft(kind)
      await load()
    })
  }

  function removePreset(preset: Preset) {
    if (!canDelete || dirty || bindings.some(binding => binding.preset_id === preset.id)) return
    void execute(async () => {
      await $fetch(endpoint + '/' + preset.id, { method: 'DELETE' })
      toast.success(tx('deleted'))
      hydrateDraft(kind)
      navigate('catalog','')
      await load()
    })
  }

  function attach() {
    if (!canUpdate || !selected || !bindingValid || !selectedCore || !selectedInbound) return
    void execute(async () => {
      await $fetch(endpoint + '/bindings', {
        method: 'POST',
        body: { preset_id: selected.id, core_id: Number(selectedCore), inbound_tag: selectedInbound },
      })
      toast.success(tx('bound'))
      await load()
    })
  }

  function applyCore(coreId: number) {
    if (!canUpdate || !groupedBindings.some(group => group.coreId === coreId)) return
    void execute(async () => {
      const result = await $fetch<{ queued_nodes: number; status: string }>(`/api/core/${coreId}/apply`, { method: 'POST' })
      if (result.queued_nodes > 0) toast.success(`${tx('queuedSuccess')}: ${result.queued_nodes}. ${tx('queuedVerify')}`)
      else toast.info(tx('queuedNone'))
    })
  }

  const materialReady = matchesDraft && Boolean(name.trim() && hasNewPresetMaterial(kind, fields))
  const canManage = canAct && matchesDraft && (selected ? canUpdate : !selectedId && canCreate)
  const editingPreset = selected ?? (matchesDraft ? draftBaseline?.preset : undefined)
  return <div className="min-w-0 space-y-3" data-testid="xray-presets-workspace">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 flex-wrap gap-1" aria-label={tx('kindLabel')}>
        {(['reality', 'vless', 'routing'] as const).map(typ => <Button type="button" key={typ}
          size="sm" variant={kind === typ ? 'default' : 'ghost'} aria-pressed={kind === typ}
          disabled={busy} onClick={() => typ !== kind && confirmDiscardFor(() => chooseKind(typ))}>
          {displayKind[typ]}
        </Button>)}
      </div>
      <div className="flex items-center gap-2">
        <Button type="button" size="icon-md" variant="outline" aria-label={tx('reload')} title={tx('reload')}
          disabled={loading || busy} onClick={() => void load()}><RefreshCw className={cn('size-4', loading && 'animate-spin')} /></Button>
        {canCreate && tab !== 'editor' && <Button size="sm" disabled={!ready || busy || revisionConflict} onClick={() => confirmDiscardFor(startNew)}><Plus className="size-4" />{tx('create')}</Button>}
      </div>
    </div>
    <p className="text-xs text-muted-foreground">{tx('description')}</p>
    {loadError && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 p-3 text-sm text-destructive">
      <span>{tx('loadFailed')}: {tx(loadError)}</span>
      <Button type="button" size="sm" variant="outline" disabled={loading || busy} onClick={() => void load()}>{tx('reload')}</Button>
    </div>}
    {revisionConflict && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 p-3 text-sm">
      <span>{tx('draftConflict')}</span>
      <Button size="sm" variant="outline" onClick={() => confirmDiscardFor(() => {
        if (selected) hydrateDraft(kind, selected)
        else { hydrateDraft(kind); navigate('catalog', '') }
      })}>{tx('loadCurrent')}</Button>
    </div>}
    {missingPreset && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>{tx('missingPreset')}</span><Button variant="outline" size="sm" disabled={busy} onClick={returnToCatalog}>{tx('catalog')}</Button></div>}
    {tab === 'editor' && !(selectedId ? canUpdate : canCreate) && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>{tx('editorDenied')}</span><Button variant="outline" size="sm" onClick={returnToCatalog}>{tx('catalog')}</Button></div>}
    {tab === 'editor' && loading && <p role="status" className="text-sm text-muted-foreground">{tx('loading')}</p>}
    {tab !== 'editor' && <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-0 w-full sm:max-w-xs">
          <Search className="absolute start-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-9 ps-8" aria-label={tx('searchPresets')} placeholder={tx('searchPresets')} value={search} onChange={event => setSearch(event.target.value)} />
        </div>
        {ready && <span className="text-xs tabular-nums text-muted-foreground">{tx('found')}: {visiblePresets.length} / {filtered.length}</span>}
      </div>
      {loading && <p role="status" className="text-sm text-muted-foreground">{tx('loading')}</p>}
      {ready && (visiblePresets.length === 0
        ? <p role="status" className="rounded-md border p-5 text-center text-sm text-muted-foreground">{tx(filtered.length ? 'noMatches' : 'empty')}</p>
        : <div className="min-w-0 overflow-hidden rounded-md border">
          <Table aria-label={tx('catalog')}>
            <TableHeader><TableRow className="hover:bg-transparent">
              <TableHead className="h-8 text-start">{tx('name')}</TableHead>
              <TableHead className="h-8 w-20 text-end">{tx('revision')}</TableHead>
              <TableHead className="h-8 w-20 text-end">{tx('bindingsCount')}</TableHead>
              <TableHead className="h-8 w-10"><span className="sr-only">{tx('details')}</span></TableHead>
            </TableRow></TableHeader>
            <TableBody>{visiblePresets.map(item => {
              const count = bindings.filter(binding => binding.preset_id === item.id).length
              return <TableRow key={item.id} data-state={selectedId === item.id ? 'selected' : undefined}>
                <TableCell className="py-1.5 min-w-0">
                  <button type="button" className="max-w-full break-words text-start font-medium hover:underline" disabled={busy}
                    onClick={() => confirmDiscardFor(() => selectPreset(item))}>{item.name}</button>
                </TableCell>
                <TableCell className="py-1.5 text-end tabular-nums text-muted-foreground">{item.revision}</TableCell>
                <TableCell className="py-1.5 text-end tabular-nums">
                  <button type="button" className="rounded px-2 py-1 hover:bg-muted" disabled={busy}
                    aria-label={t('nodes.presets.workspace.openUsage', { name: item.name, count })}
                    onClick={() => confirmDiscardFor(() => selectPreset(item, 'bindings'))}>{count}</button>
                </TableCell>
                <TableCell className="py-1">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" size="icon" variant="ghost" disabled={busy} aria-label={t('nodes.presets.workspace.rowActions', { name: item.name })}><MoreVertical className="size-4" /></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => confirmDiscardFor(() => selectPreset(item))}>{tx('details')}</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => confirmDiscardFor(() => selectPreset(item, 'bindings'))}>{tx('coreBindings')}</DropdownMenuItem>
                      {canUpdate && <DropdownMenuItem onSelect={() => confirmDiscardFor(() => selectPreset(item, 'editor'))}>{tx('newRevision')}</DropdownMenuItem>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            })}</TableBody>
          </Table>
        </div>)}
    </>}
    {tab !== 'editor' && selected && ready && <section className="min-w-0 space-y-3 rounded-md border p-3" aria-label={tx('selectedLabel')}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0"><h3 className="break-words text-base font-semibold">{selected.name}</h3><p className="text-sm text-muted-foreground">{displayKind[selected.kind]} · {tx('revision')} {selected.revision}</p></div>
              <div className="flex items-center gap-2">
                <Badge variant="outline">{presetBindings.length} {tx('bindingsCount')}</Badge>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={returnToCatalog}>{tx('closeDetails')}</Button>
              </div>
            </div>
            <dl className="divide-y border-t">
              {presetPublicInfo(kind, selected.data).map(item => <div key={item.label} className="grid min-w-0 gap-1 py-2 text-sm sm:grid-cols-[minmax(120px,1fr)_minmax(0,2fr)]">
                <dt className="font-medium text-muted-foreground">{({
                  'Публичный X25519': tx('publicX25519'),
                  'Short IDs': tx('publicShortIds'),
                  'ML-DSA65 verify': tx('publicMldsa'),
                  'VLESS Encryption (клиент)': tx('publicVless'),
                  'Routing JSON (без приватных ключей)': tx('publicRouting'),
                } as Record<string, string>)[item.label] ?? item.label}</dt>
                <dd className="min-w-0 whitespace-pre-wrap break-all font-mono text-xs">{item.value}</dd>
              </div>)}
            </dl>
            {canUpdate && <div className="space-y-2 border-t pt-3">
              <label className="block space-y-2 text-sm"><span>{tx('name')}</span>
                <Input aria-label={tx('renameInput')} value={name} maxLength={120} disabled={!canManage} onChange={e => setName(e.target.value)} />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={!canManage || !name.trim() || name.trim() === selected.name} onClick={renamePreset}>{tx(kind === 'routing' ? 'renameMetadata' : 'rename')}</Button>
                <Button size="sm" variant="outline" disabled={!canManage} onClick={() => confirmDiscardFor(() => selectPreset(selected, 'editor'))}>{tx('newRevision')}</Button>
              </div>
            </div>}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
              <span className="text-xs text-muted-foreground">{tx('savedOnly')}</span>
              {canDelete && <AlertDialog>
                <AlertDialogTrigger asChild><Button size="sm" variant="destructive" disabled={!canAct || dirty || presetBindings.length > 0}>{tx('delete')}</Button></AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader><AlertDialogTitle>{t('nodes.presets.workspace.deleteTitle', { name: selected.name })}</AlertDialogTitle>
                    <AlertDialogDescription>{tx('deleteDescription')}</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter><AlertDialogCancel>{tx('cancel')}</AlertDialogCancel>
                    <AlertDialogAction onClick={() => removePreset(selected)}>{tx('deleteConfirm')}</AlertDialogAction></AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>}
            </div>
          </section>}
      {tab === 'editor' && (!missingPreset || revisionConflict) && (selectedId ? canUpdate : canCreate) && <div className="space-y-3">
        <Button variant="ghost" size="sm" disabled={busy} onClick={cancelEditor}><ArrowLeft className="size-4 rtl:rotate-180" />{selectedId ? tx('details') : tx('catalog')}</Button>
        <section className="min-w-0 space-y-4 rounded-lg border p-4" aria-label={tx('editorLabel')}>
          <div className="space-y-1">
            <h3 className="text-base font-semibold">{editingPreset ? t('nodes.presets.workspace.revisionHeading', { name: editingPreset.name }) : tx('createHeading')}</h3>
            {editingPreset && <p className="text-sm text-muted-foreground">{tx(kind === 'routing' ? 'routingRevisionWarning' : 'rotationWarning')}</p>}
          </div>
          <label className="block space-y-2 text-sm"><span>{tx('name')}</span>
            <Input aria-label={tx('newName')} value={name} maxLength={120} disabled={busy || !canManage} onChange={event => setName(event.target.value)} />
          </label>
          {kind === 'reality' && <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" type="button" disabled={busy || !canManage} onClick={() => {
                const pair = generateRealityKeyPair()
                setFields(current => ({...current,private_key:pair.privateKey,public_key:pair.publicKey}))
              }}>{tx('generateKey')}</Button>
              <Button size="sm" variant="outline" type="button" disabled={busy || !canManage} onClick={() => {
                const shortId = generateRealityShortId()
                setFields(current => ({...current,short_ids:[current.short_ids?.trim(),shortId].filter(Boolean).join(', ')}))
              }}>{tx('generateShortId')}</Button>
            </div>
            <label className="block space-y-2 text-sm"><span>{tx('privateKey')}</span>
              <Input type="password" autoComplete="new-password" aria-label={tx('privateKeyInput')} value={fields.private_key ?? ''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,private_key:e.target.value}))}/>
            </label>
            <label className="block space-y-2 text-sm"><span>{tx('publicKey')}</span>
              <Input className="font-mono text-xs" aria-label={tx('publicKeyInput')} value={fields.public_key ?? ''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,public_key:e.target.value}))}/>
            </label>
            <label className="block space-y-2 text-sm"><span>{tx('shortIds')}</span>
              <Input aria-label={tx('shortIdsInput')} value={fields.short_ids ?? ''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,short_ids:e.target.value}))}/>
            </label>
            <details className="space-y-3 rounded-md border p-3">
              <summary className="cursor-pointer text-sm font-medium">{tx('mldsaExtra')}</summary>
              <label className="mt-3 block space-y-2 text-sm"><span>{tx('mldsaSeed')}</span>
                <Input type="password" autoComplete="new-password" aria-label={tx('mldsaSeed')} value={fields.mldsa65_seed ?? ''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,mldsa65_seed:e.target.value}))}/>
              </label>
              <label className="mt-3 block space-y-2 text-sm"><span>{tx('mldsaVerify')}</span>
                <Input aria-label={tx('mldsaVerify')} value={fields.mldsa65_verify ?? ''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,mldsa65_verify:e.target.value}))}/>
              </label>
            </details>
          </div>}
          {kind === 'vless' && <div className="space-y-3">
            <p className="text-xs text-muted-foreground">{tx('vlessHint')}</p>
            <label className="block space-y-2 text-sm"><span>{tx('vlessDecryption')}</span>
              <Input type="password" autoComplete="new-password" aria-label={tx('vlessDecryption')} value={fields.decryption??''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,decryption:e.target.value}))}/>
            </label>
            <label className="block space-y-2 text-sm"><span>{tx('vlessEncryption')}</span>
              <Textarea aria-label={tx('vlessEncryption')} className="font-mono text-xs" value={fields.encryption??''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,encryption:e.target.value}))}/>
            </label>
          </div>}
          {kind === 'routing' && <label className="block space-y-2 text-sm"><span>{tx('routingJson')}</span>
            <Textarea rows={10} aria-label={tx('routingInput')} className="font-mono text-xs" value={fields.routing??''} disabled={busy || !canManage} onChange={e => setFields(v=>({...v,routing:e.target.value}))}/>
          </label>}
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            {!selectedId ? <Button disabled={!canManage || !materialReady} onClick={saveMaterial}>{tx('create')}</Button> : <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="destructive" disabled={!canManage || !materialReady}>{tx('saveRevision')}</Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader><AlertDialogTitle>{tx('replaceTitle')}</AlertDialogTitle>
                  <AlertDialogDescription>{t(kind === 'routing' ? 'nodes.presets.workspace.replaceRoutingDescription' : 'nodes.presets.workspace.replaceDescription', { name: editingPreset?.name ?? '' })}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter><AlertDialogCancel>{tx('cancel')}</AlertDialogCancel><AlertDialogAction onClick={saveMaterial}>{tx('replaceConfirm')}</AlertDialogAction></AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>}
            <Button variant="outline" size="sm" disabled={busy} onClick={cancelEditor}>{tx('cancel')}</Button>
          </div>
        </section>
      </div>}
      {tab !== 'editor' && selected && ready && <section ref={usageSection} className="space-y-3 rounded-md border p-3">
          <h3 className="text-base font-semibold">{tx('bindingsHeading')}</h3>
            <p className="text-sm text-muted-foreground">{tx('bindingHint')}</p>
            {canUpdate && <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <label className="space-y-2 text-sm"><span>{tx('savedCore')}</span>
                <select className="bg-background h-10 w-full rounded-md border px-2" value={selectedCore} disabled={!canAct} aria-label={tx('coreSelect')}
                  onChange={e=>{setSelectedCore(e.target.value);setSelectedInbound(kind==='routing'?'__routing__':'')}}>
                  <option value="">{tx('chooseCore')}</option>
                  {cores.map(core=><option value={core.core_id} key={core.core_id}>{core.core_name}</option>)}
                </select>
              </label>
              <label className="space-y-2 text-sm"><span>{kind==='routing' ? tx('routing') : tx('inboundLabel')}</span>
                <select className="bg-background h-10 w-full rounded-md border px-2" value={selectedInbound} disabled={!canAct || !selectedCore} aria-label={tx('inboundSelect')}
                  onChange={e=>setSelectedInbound(e.target.value)}>
                  <option value="">{tx('chooseInbound')}</option>
                  {availableInbounds.map(item=><option value={item.tag} key={item.tag}>{item.tag}</option>)}
                </select>
              </label>
            </div>}
            {canUpdate && <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button disabled={!canAct || !bindingValid} size="sm">{tx('bindingButton')}</Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader><AlertDialogTitle>{tx('bindTitle')}</AlertDialogTitle>
                  <AlertDialogDescription>{t('nodes.presets.workspace.bindingTarget', { preset: selected.name, core: cores.find(item => String(item.core_id) === selectedCore)?.core_name ?? selectedCore, target: selectedInbound === '__routing__' ? tx('routing') : selectedInbound })} {replacingBinding ? t('nodes.presets.workspace.replaceBindingDescription', { name: presets.find(item => item.id === targetBinding?.preset_id)?.name ?? tx('unknownPreset') }) : ''} {tx('bindDescription')}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter><AlertDialogCancel>{tx('cancel')}</AlertDialogCancel><AlertDialogAction onClick={attach}>{tx('bindConfirm')}</AlertDialogAction></AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>}
          <div className="space-y-2 border-t pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">{tx('usedWhere')}</p>
              {canReadNodes && <Link to="/nodes" className="text-xs text-primary hover:underline">{tx('serverStatusLink')}</Link>}
            </div>
            <p className="text-xs text-muted-foreground">{tx('runtimeStatusNote')}</p>
            {groupedBindings.length === 0 ? <p role="status" className="text-sm text-muted-foreground">{tx('unused')}</p> :
              <div className="min-w-0 overflow-hidden rounded-md border">
                <Table aria-label={tx('usedWhere')}>
                  <TableHeader><TableRow className="hover:bg-transparent">
                    <TableHead className="h-8 text-start">{tx('savedCore')}</TableHead>
                    <TableHead className="h-8 text-start">{kind === 'routing' ? tx('routing') : tx('inboundLabel')}</TableHead>
                    {canUpdate && <TableHead className="h-8 text-end"><span className="sr-only">{tx('applyButton')}</span></TableHead>}
                  </TableRow></TableHeader>
                  <TableBody>{groupedBindings.map(group => <TableRow key={group.coreId}>
                    <TableCell className="py-1.5 min-w-0 break-words">{canUpdate ? <Link className="font-medium text-primary hover:underline" to={`/nodes/cores/${group.coreId}`}>{cores.find(c=>c.core_id===group.coreId)?.core_name ?? `Core #${group.coreId}`}</Link> : <span>{cores.find(c=>c.core_id===group.coreId)?.core_name ?? `Core #${group.coreId}`}</span>}</TableCell>
                    <TableCell className="py-1.5 break-all text-xs text-muted-foreground">{group.items.map(item => item.inbound_tag === '__routing__' ? tx('routing') : item.inbound_tag).join(', ')}</TableCell>
                    {canUpdate && <TableCell className="py-1 text-end">
                      <AlertDialog>
                        <AlertDialogTrigger asChild><Button type="button" variant="outline" size="sm" disabled={!canAct}>{tx('applyButton')}</Button></AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader><AlertDialogTitle>{tx('applyTitle')}</AlertDialogTitle>
                            <AlertDialogDescription>{tx('applyDescription')}</AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter><AlertDialogCancel>{tx('cancel')}</AlertDialogCancel><AlertDialogAction onClick={() => applyCore(group.coreId)}>{tx('queue')}</AlertDialogAction></AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </TableCell>}
                  </TableRow>)}</TableBody>
                </Table>
              </div>}
          </div>
        </section>}
    <AlertDialog open={blocker.state === 'blocked'} onOpenChange={open => { if (!open && blocker.state === 'blocked') blocker.reset() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tx(busy ? 'busyTitle' : 'discardTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{tx(busy ? 'busyDescription' : 'discardDescription')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{tx('cancel')}</AlertDialogCancel>
          {!busy && <AlertDialogAction onClick={event => {
            event.preventDefault()
            if (blocker.state === 'blocked' && !busyRef.current) {
              setDraftBaseline(null)
              setName('')
              setFields(newPresetFields(kind))
              blocker.proceed()
            }
          }}>{tx('discardConfirm')}</AlertDialogAction>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={pendingDiscard !== null} onOpenChange={open => { if (!open) setPendingDiscard(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tx('discardTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{tx('discardDescription')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{tx('cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={() => {
            const action = pendingDiscard
            setPendingDiscard(null)
            action?.()
          }}>{tx('discardConfirm')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}
