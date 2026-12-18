import type { RefObject } from 'react'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { Input } from '@/shared/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { MoreVertical, Plus, Search, RefreshCw } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/shared/ui/alert-dialog'
import { presetPublicInfo, type CorePresetKind, type CorePresetTab } from '@/entities/core-preset'
import {
  displayKind, type Preset, type Binding, type PresetTranslate, type WorkspaceTranslate, type PresetDiscardState,
  type usePresetBlockedNavigation,
} from './xray-preset-workspace-state'
import type { workspacePresetNavigation } from './xray-preset-workspace-actions'

type NavigationActions = ReturnType<typeof workspacePresetNavigation>
type SelectActions = Pick<NavigationActions, 'selectPreset'> & Pick<PresetDiscardState, 'confirmDiscardFor'>

type ToolbarProps = Pick<NavigationActions, 'chooseKind' | 'startNew'> & Pick<PresetDiscardState, 'confirmDiscardFor'> & {
  kind: CorePresetKind
  tab: CorePresetTab
  busy: boolean
  loading: boolean
  canCreate: boolean
  ready: boolean
  revisionConflict: boolean
  tx: WorkspaceTranslate
  load: () => Promise<void>
}

export function XrayPresetToolbar({ kind, tab, busy, loading, canCreate, ready, revisionConflict, tx, load, chooseKind, startNew, confirmDiscardFor }: ToolbarProps) {
  return (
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
  )
}

type PresetNoticeProps = Pick<NavigationActions, 'loadCurrent' | 'returnToCatalog'> & {
  loadError: string
  busy: boolean
  loading: boolean
  revisionConflict: boolean
  missingPreset: boolean
  tab: CorePresetTab
  selectedId: string
  canCreate: boolean
  canUpdate: boolean
  tx: WorkspaceTranslate
  load: () => Promise<void>
}

export function XrayPresetNotices(props: PresetNoticeProps) {
  const { loadError, busy, loading, revisionConflict, missingPreset, tab, selectedId, canCreate, canUpdate, tx, load, loadCurrent, returnToCatalog } = props
  return (
    <>
    {loadError && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 p-3 text-sm text-destructive">
      <span>{tx('loadFailed')}: {tx(loadError)}</span>
      <Button type="button" size="sm" variant="outline" disabled={loading || busy} onClick={() => void load()}>{tx('reload')}</Button>
    </div>}
    {revisionConflict && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 p-3 text-sm">
      <span>{tx('draftConflict')}</span>
      <Button size="sm" variant="outline" onClick={loadCurrent}>{tx('loadCurrent')}</Button>
    </div>}
    {missingPreset && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>{tx('missingPreset')}</span><Button variant="outline" size="sm" disabled={busy} onClick={returnToCatalog}>{tx('catalog')}</Button></div>}
    {tab === 'editor' && !(selectedId ? canUpdate : canCreate) && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>{tx('editorDenied')}</span><Button variant="outline" size="sm" onClick={returnToCatalog}>{tx('catalog')}</Button></div>}
    {tab === 'editor' && loading && <p role="status" className="text-sm text-muted-foreground">{tx('loading')}</p>}
    </>
  )
}

type CatalogRowProps = SelectActions & {
  item: Preset
  selectedId: string
  busy: boolean
  canUpdate: boolean
  bindings: Binding[]
  t: PresetTranslate
  tx: WorkspaceTranslate
}

function PresetCatalogRow({ item, selectedId, busy, canUpdate, bindings, t, tx, confirmDiscardFor, selectPreset }: CatalogRowProps) {
  const count = bindings.filter(binding => binding.preset_id === item.id).length
  return <TableRow data-state={selectedId === item.id ? 'selected' : undefined}>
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
                      {canUpdate && !item.reusable_source && <DropdownMenuItem onSelect={() => confirmDiscardFor(() => selectPreset(item, 'editor'))}>{tx('newRevision')}</DropdownMenuItem>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
}

type CatalogProps = Omit<CatalogRowProps, 'item'> & {
  search: string
  setSearch: (value: string) => void
  ready: boolean
  loading: boolean
  visiblePresets: Preset[]
  filtered: Preset[]
}

export function XrayPresetCatalog(props: CatalogProps) {
  const { search, setSearch, ready, loading, visiblePresets, filtered, selectedId, busy, canUpdate, bindings, t, tx, confirmDiscardFor, selectPreset } = props
  return (
    <>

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
            <TableBody>{visiblePresets.map(item => (
              <PresetCatalogRow key={item.id} {...{ item, selectedId, busy, canUpdate, bindings, t, tx, confirmDiscardFor, selectPreset }} />
            ))}</TableBody>
          </Table>
        </div>)}
    </>
  )
}

type PresetDetailsProps = SelectActions & Pick<NavigationActions, 'returnToCatalog'> & {
  selected: Preset
  kind: CorePresetKind
  busy: boolean
  name: string
  setName: (value: string) => void
  canManage: boolean
  canAct: boolean
  canUpdate: boolean
  canDelete: boolean
  dirty: boolean
  presetBindings: Binding[]
  tx: WorkspaceTranslate
  t: PresetTranslate
  renamePreset: () => void
  removePreset: (preset: Preset) => void
}

export function XrayPresetDetails(props: PresetDetailsProps) {
  const { selected, kind, busy, name, setName, canManage, canAct, canUpdate, canDelete, dirty, presetBindings, tx, t,
    renamePreset, removePreset, returnToCatalog, confirmDiscardFor, selectPreset } = props
  return (
    <section className="min-w-0 space-y-3 rounded-md border p-3" aria-label={tx('selectedLabel')}>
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
                <Button size="sm" variant="outline" disabled={!canManage || !!selected.reusable_source} onClick={() => confirmDiscardFor(() => selectPreset(selected, 'editor'))}>{tx('newRevision')}</Button>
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
    </section>
  )
}

type SafetyDialogProps = Pick<PresetDiscardState, 'pendingDiscard' | 'setPendingDiscard'> & {
  blocker: ReturnType<typeof usePresetBlockedNavigation>
  busyRef: RefObject<boolean>
  busy: boolean
  tx: WorkspaceTranslate
  clearDraft: () => void
}

export function XrayPresetSafetyDialogs({ blocker, busyRef, busy, tx, clearDraft, pendingDiscard, setPendingDiscard }: SafetyDialogProps) {
  return (
    <>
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
              clearDraft()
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
    </>
  )
}
