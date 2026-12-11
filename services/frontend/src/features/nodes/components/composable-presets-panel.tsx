import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useBeforeUnload, useBlocker } from 'react-router'
import { useTranslation } from 'react-i18next'
import type { ColumnDef } from '@tanstack/react-table'
import { toast } from 'sonner'
import { Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { JsonCodeEditorPanel } from '@/features/core-editor/components/shared/json-code-editor-panel'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { insertPresetAtPointer, type PresetInsertion, type ProtectedReference } from './composable-preset-insertion'
import { CopyButton } from '@/components/common/copy-button'
import { CoreEditorDataTable } from '@/features/core-editor/components/shared/core-editor-data-table'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { $fetch } from '@/service/http'

type BlockEngine = 'any' | 'xray' | 'blazecore' | 'wg'
type Block = { id: string; name: string; kind: string; engine: BlockEngine; schema_version: number;
  revision: number; dependencies: Array<{ kind: 'block' | 'tls'; id: string }> }
type TlsResource = { id: string; name: string; revision: number; fingerprint_sha256: string }
type Impact = { dependent_blocks: Block[]; dependent_cores: Array<{id: string; name: string; revision: number}>;
  count: number; runtime_state: 'not_queued'; requires_node_apply: boolean }
type Draft = { name: string; engine: BlockEngine; kind: string; json: string }
type BlockCapabilities = { blazecore: Array<{ kind: string; shape: 'object' | 'array' }>;
  blazecore_default_kind: string; revision_model: string; requires_manual_node_apply: boolean }
const emptyDraft = (): Draft => ({ name: '', engine: 'any', kind: 'proxy-users', json: '{\n  \n}' })
const endpoint = '/api/composable-presets'

/** A single catalog workspace; block bodies are write-only, never rehydrated from Backend. */
export function ComposablePresetsPanel({ canCreate, canUpdate, canDelete }: {
  canCreate: boolean; canUpdate: boolean; canDelete: boolean
}) {
  const { t } = useTranslation()
  const tx = (key: string) => t(`nodes.presets.blocks.${key}`)
  const [blocks, setBlocks] = useState<Block[]>([])
  const [tls, setTls] = useState<TlsResource[]>([])
  const [capabilities, setCapabilities] = useState<BlockCapabilities | null>(null)
  const [referenceId, setReferenceId] = useState('')
  const [referenceMode, setReferenceMode] = useState<PresetInsertion>('merge')
  const [referencePointer, setReferencePointer] = useState('')
  const [referencePinned, setReferencePinned] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const [impact, setImpact] = useState<Impact | null>(null)
  const [impactError, setImpactError] = useState(false)
  const [editing, setEditing] = useState<Block | null | undefined>(undefined)
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [original, setOriginal] = useState<Draft>(emptyDraft)
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState<'overwrite' | 'delete' | null>(null)
  const selected = blocks.find(block => block.id === selectedId)
  const dirty = editing !== undefined && JSON.stringify(draft) !== JSON.stringify(original)

  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty &&
    (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search))
  useBeforeUnload(useCallback(event => {
    if (dirty || pending) { event.preventDefault(); event.returnValue = '' }
  }, [dirty, pending]))

  const refresh = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try {
      const [items, certificates, manifest] = await Promise.all([
        $fetch<Block[]>(endpoint, { retry: 0 }),
        $fetch<TlsResource[]>('/api/tls-presets', { retry: 0 }).catch(() => []),
        $fetch<BlockCapabilities>(`${endpoint}/capabilities`, { retry: 0 }).catch(() => null),
      ])
      setBlocks(items)
      setTls(certificates)
      setCapabilities(manifest)
    } catch { setLoadError(true) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  useEffect(() => {
    if (!selectedId) { setImpact(null); return }
    let cancelled = false
    setImpact(null)
    setImpactError(false)
    void $fetch<Impact>(`${endpoint}/${selectedId}/impact`, { retry: 0 })
      .then(result => { if (!cancelled) setImpact(result) })
      .catch(() => { if (!cancelled) setImpactError(true) })
    return () => { cancelled = true }
  }, [selectedId, blocks])

  const columns = useMemo((): ColumnDef<Block, unknown>[] => [
    { accessorKey: 'name', header: tx('name'), cell: ({ row }) => <span className="break-words font-medium">{row.original.name}</span> },
    { accessorKey: 'kind', header: tx('kind'), cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.kind}</span> },
    { accessorKey: 'engine', header: tx('engine'), cell: ({ row }) => <Badge variant="outline">{row.original.engine}</Badge> },
    { accessorKey: 'revision', header: tx('revision'), cell: ({ row }) => `v${row.original.revision}` },
    { id: 'links', header: tx('dependencies'), cell: ({ row }) => String(row.original.dependencies.length) },
    { id: 'open', header: tx('actions'), cell: ({ row }) => <Button type="button" size="sm" variant="ghost"
      onClick={event => { event.stopPropagation(); setSelectedId(row.original.id) }}>{tx('open')}</Button> },
  ], [t])

  function openEditor(item?: Block) {
    const value = item
      ? { name: item.name, engine: item.engine, kind: item.kind, json: '' }
      : emptyDraft()
    setDraft(value)
    setOriginal(value)
    setReferenceId('')
    setReferenceMode('merge')
    setReferencePointer('')
    setReferencePinned(false)
    setEditing(item ?? null)
  }
  function closeEditor() {
    if (pending) return
    setEditing(undefined)
    setDraft(emptyDraft())
    setOriginal(emptyDraft())
  }

  const compatibleBlocks = blocks.filter(block => block.id !== editing?.id &&
    (block.engine === 'any' || (draft.engine !== 'any' && block.engine === draft.engine)))
  const selectedRefBlock = referenceId.startsWith('block:')
    ? compatibleBlocks.find(block => block.id === referenceId.slice(6)) : null
  const selectedRefTls = referenceId.startsWith('tls:')
    ? tls.find(resource => resource.id === referenceId.slice(4)) : null
  const canInsertRef = !!selectedRefBlock || !!selectedRefTls

  function insertReference() {
    if (!canInsertRef || pending || editing === undefined) return
    const ref: ProtectedReference = selectedRefBlock
      ? { kind: 'block', id: selectedRefBlock.id, revision: referencePinned ? selectedRefBlock.revision : null }
      : { kind: 'tls', id: selectedRefTls!.id, revision: referencePinned ? selectedRefTls!.revision : null }
    try {
      const json = insertPresetAtPointer(draft.json, ref, referenceMode, referencePointer.trim())
      setDraft(old => ({ ...old, json }))
    } catch { toast.error(t('coreEditor.blaze.presetInsertError')) }
  }

  const canWrite = !!draft.name.trim() && !!draft.kind.trim() && !!draft.json.trim() &&
    !pending && (editing === null ? canCreate : canUpdate)

  async function save() {
    if (!canWrite || editing === undefined) return
    let document: unknown
    try { document = JSON.parse(draft.json) }
    catch { toast.error(tx('jsonError')); return }
    setPending(true)
    try {
      const response = await $fetch<Block>(editing
        ? `${endpoint}/${editing.id}` : endpoint, {
        method: editing ? 'PUT' : 'POST', body: {
          name: draft.name.trim(), engine: draft.engine, kind: draft.kind.trim(),
          schema_version: 1, document,
          ...(editing ? { expected_revision: editing.revision } : {}),
        },
      })
      closeEditorAfterSave()
      setSelectedId(response.id)
      toast.success(tx('saved'))
      await refresh()
    } catch (error) {
      const status = (error as { status?: number }).status
      toast.error(status === 409 ? tx('conflict') : tx('saveError'))
    } finally { setPending(false) }
  }
  function closeEditorAfterSave() {
    setEditing(undefined)
    setDraft(emptyDraft())
    setOriginal(emptyDraft())
  }

  async function remove() {
    setConfirm(null)
    if (!selected || !canDelete || pending || (impact?.count ?? 1) > 0) return
    setPending(true)
    try {
      await $fetch(`${endpoint}/${selected.id}?expected_revision=${selected.revision}`, { method: 'DELETE' })
      setSelectedId('')
      toast.success(tx('deleted'))
      await refresh()
    } catch { toast.error(tx('conflict')) }
    finally { setPending(false) }
  }

  return <section className="min-w-0 space-y-4" data-testid="composable-preset-blocks">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-base font-semibold">{tx('title')}</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">{tx('description')}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={loading || pending} onClick={() => void refresh()}>
          <RefreshCw className="me-2 size-4" aria-hidden />{tx('reload')}
        </Button>
        {canCreate && <Button type="button" size="sm" disabled={pending} onClick={() => openEditor()}>
          <Plus className="me-2 size-4" aria-hidden />{tx('new')}
        </Button>}
      </div>
    </div>
    {loadError && <p role="alert" className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">{tx('loadError')}</p>}
    {loading && <p role="status" className="text-sm text-muted-foreground">{tx('loading')}</p>}
    {!loading && !loadError && <CoreEditorDataTable columns={columns} data={blocks}
      getRowId={block => block.id}
      getSearchableText={block => `${block.name} ${block.engine} ${block.kind}`}
      onRowClick={item => setSelectedId(item.id)}
      canEditRow={() => false} enableSelection={false}
      searchPlaceholder={tx('search')} emptyLabel={tx('empty')} />}
    {selected && <div className="space-y-3 rounded-md border p-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 break-words font-medium">{selected.name}</h3>
        <Badge variant="outline">{selected.engine} / {selected.kind} · v{selected.revision}</Badge>
      </div>
      <p className="text-xs text-muted-foreground">{tx('secretNote')}</p>
      <div className="flex min-w-0 items-center gap-2">
        <code className="min-w-0 flex-1 select-all break-all text-xs">%preset:block:{selected.id}%</code>
        <CopyButton value={`%preset:block:${selected.id}%`} copiedMessage="copied" defaultMessage="clickToCopy" />
      </div>
      <div className="flex flex-wrap gap-2">
        {canUpdate && <Button type="button" variant="outline" size="sm" disabled={pending}
          onClick={() => openEditor(selected)}>{tx('replace')}</Button>}
        {canDelete && <Button type="button" size="sm" variant="outline" disabled={pending || !impact || impact.count > 0}
          onClick={() => setConfirm('delete')}>{tx('delete')}</Button>}
      </div>
      <h4 className="text-sm font-semibold">{tx('dependencyHeading')}</h4>
      {selected.dependencies.length === 0
        ? <p className="text-xs text-muted-foreground">{tx('noDependencies')}</p>
        : selected.dependencies.map(ref => <div key={`${ref.kind}:${ref.id}`} className="flex items-center gap-2 text-xs">
          <code className="min-w-0 flex-1 break-all">{ref.kind}: {ref.id}</code>
          <CopyButton value={`%preset:${ref.kind}:${ref.id}%`} />
        </div>)}
      <h4 className="text-sm font-semibold">{tx('impactHeading')}</h4>
      {impactError && <p role="alert" className="text-xs text-destructive">{tx('loadError')}</p>}
      {impact && <>
        <p className="text-xs text-muted-foreground">{tx('impactDisclaimer')}</p>
        {impact.count === 0 && <p className="text-sm text-muted-foreground">{tx('unused')}</p>}
        {!!impact.dependent_blocks.length && <ul className="list-inside list-disc space-y-1 text-sm">
          {impact.dependent_blocks.map(item => <li key={item.id} className="break-words">
            {item.name} · v{item.revision} ({item.engine})
          </li>)}
        </ul>}
        {!!impact.dependent_cores?.length && <div className="space-y-2">
          <h5 className="text-sm font-semibold">{t('coreEditor.blaze.presetDependentCores')}</h5>
          <div className="grid gap-2 sm:grid-cols-2">
            {impact.dependent_cores.map(item => <Link key={item.id} to={`/nodes/cores/${item.id}?tab=presets`}
              className="min-w-0 rounded-md border p-3 text-sm text-primary hover:bg-muted/40 hover:underline">
              <span className="block break-words font-medium">{item.name}</span>
              <span className="text-xs text-muted-foreground">v{item.revision} · BlazeCore</span>
            </Link>)}
          </div>
        </div>}
      </>}
    </div>}
    {!!tls.length && <div className="space-y-2 border-t pt-3">
      <h3 className="text-sm font-semibold">{tx('tlsHeading')}</h3>
      <p className="text-xs text-muted-foreground">{tx('tlsDescription')}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {tls.map(cert => <div key={cert.id} className="min-w-0 rounded-md border p-2 text-sm">
          <div className="flex justify-between gap-2"><span className="break-words font-medium">{cert.name} · v{cert.revision}</span>
            <CopyButton value={`%preset:tls:${cert.id}%`} />
          </div>
          <code className="block break-all text-xs text-muted-foreground">%preset:tls:{cert.id}%</code>
        </div>)}
      </div>
    </div>}
    {editing !== undefined && <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open) closeEditor() }}
      title={editing ? tx('replaceTitle') : tx('newTitle')} description={tx('writeOnly')}
      showDescription size="lg" inlinePersistValidation={false}
      initialData={original} getCurrentData={() => draft}
      footerExtra={<Button type="button" disabled={!canWrite} onClick={() => editing ? setConfirm('overwrite') : void save()}>
        {pending ? tx('saving') : tx('save')}
      </Button>}>
      <div className="space-y-3">
        <label className="block space-y-1 text-sm"><span>{tx('name')}</span>
          <Input aria-label={tx('name')} value={draft.name} maxLength={120} disabled={pending} onChange={event => setDraft(value => ({ ...value, name: event.target.value }))} />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-sm"><span>{tx('engine')}</span>
            <Select value={draft.engine} disabled={pending}
              onValueChange={engine => setDraft(value => ({
                ...value, engine: engine as BlockEngine,
                kind: engine === 'blazecore' && value.kind === 'proxy-users' && capabilities?.blazecore.length
                  ? capabilities.blazecore_default_kind : value.kind,
              }))}>
              <SelectTrigger aria-label={tx('engine')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="any">{tx('allEngines')}</SelectItem>
                <SelectItem value="xray">Xray</SelectItem>
                <SelectItem value="blazecore">BlazeCore</SelectItem>
                <SelectItem value="wg">WireGuard / AWG</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <label className="block space-y-1 text-sm"><span>{tx('kind')}</span>
            <Input aria-label={tx('kind')} value={draft.kind} maxLength={63} autoComplete="off" disabled={pending}
              onChange={event => setDraft(value => ({ ...value, kind: event.target.value }))} />
          </label>
        </div>
        {draft.engine === 'blazecore' && !!capabilities?.blazecore.length && <div className="space-y-2">
          <p className="text-sm font-medium">{t('coreEditor.blaze.presetManifestTitle')}</p>
          <Select value={capabilities.blazecore.some(option => option.kind === draft.kind) ? draft.kind : ''}
            onValueChange={kind => setDraft(value => ({ ...value, kind }))} disabled={pending}>
            <SelectTrigger aria-label={t('coreEditor.blaze.presetManifestTitle')}>
              <SelectValue placeholder={t('coreEditor.blaze.presetManifestChoose')} />
            </SelectTrigger>
            <SelectContent>{capabilities.blazecore.map(option => <SelectItem key={option.kind} value={option.kind}>
              {option.kind} · {option.shape === 'array' ? 'JSON Array' : 'JSON Object'}
            </SelectItem>)}</SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{t('coreEditor.blaze.presetManifestHint')}</p>
        </div>}
        <div className="min-w-0 space-y-2">
          <p className="text-sm font-medium">{tx('json')}</p>
          <div className="min-w-0 overflow-hidden rounded-md border">
            <JsonCodeEditorPanel value={draft.json} onChange={json => setDraft(value => ({ ...value, json }))}
              readOnly={pending} className="h-[40dvh] min-h-56 sm:h-[50dvh]" />
          </div>
        </div>
        <div className="space-y-3 border-t pt-3">
          <h4 className="text-sm font-semibold">{t('coreEditor.blaze.presetInsertTitle')}</h4>
          <p className="text-xs text-muted-foreground">{t('coreEditor.blaze.presetInsertHint')}</p>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className="block min-w-0 space-y-1.5 text-sm"><span>{t('coreEditor.blaze.presetInsertSource')}</span>
              <Select value={referenceId} disabled={pending}
                onValueChange={value => { setReferenceId(value); setReferenceMode('replace') }}>
                <SelectTrigger aria-label={t('coreEditor.blaze.presetInsertSource')}><SelectValue placeholder={t('coreEditor.blaze.presetInsertChoose')} /></SelectTrigger>
                <SelectContent>
                  {compatibleBlocks.map(block => <SelectItem key={`block:${block.id}`} value={`block:${block.id}`}>
                    {block.name} · {block.engine} / {block.kind} v{block.revision}
                  </SelectItem>)}
                  {tls.map(cert => <SelectItem key={`tls:${cert.id}`} value={`tls:${cert.id}`}>
                    TLS · {cert.name} · v{cert.revision}
                  </SelectItem>)}
                </SelectContent>
              </Select>
            </label>
            <label className="block min-w-0 space-y-1.5 text-sm"><span>{t('coreEditor.blaze.presetInsertMode')}</span>
              <Select value={referenceMode} disabled={pending} onValueChange={value => setReferenceMode(value as PresetInsertion)}>
                <SelectTrigger aria-label={t('coreEditor.blaze.presetInsertMode')}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="replace">{t('coreEditor.blaze.presetInsertReplace')}</SelectItem>
                  <SelectItem value="merge">{t('coreEditor.blaze.presetInsertMerge')}</SelectItem>
                  <SelectItem value="concat" disabled={!!selectedRefTls}>{t('coreEditor.blaze.presetInsertConcat')}</SelectItem>
                </SelectContent>
              </Select>
            </label>
          </div>
          <label className="block space-y-1.5 text-sm"><span>{t('coreEditor.blaze.presetInsertPointer')}</span>
            <Input aria-label={t('coreEditor.blaze.presetInsertPointer')} dir="ltr"
              value={referencePointer} placeholder="/tls" disabled={pending}
              onChange={event => setReferencePointer(event.target.value)} />
          </label>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={referencePinned} disabled={pending} onCheckedChange={setReferencePinned}
                aria-label={t('coreEditor.blaze.presetInsertPinned')} />
              {t('coreEditor.blaze.presetInsertPinned')}
            </label>
            <Button type="button" size="sm" variant="outline" disabled={!canInsertRef || pending}
              onClick={insertReference}>{t('coreEditor.blaze.presetInsertAction')}</Button>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">{tx('syntaxHelp')}</p>
      </div>
    </CoreEditorFormDialog>}
    <AlertDialog open={confirm !== null} onOpenChange={open => { if (!open) setConfirm(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{confirm === 'overwrite' ? tx('replaceTitle') : tx('deleteTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{confirm === 'overwrite' ? tx('replaceWarning') : tx('deleteWarning')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{tx('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={pending} onClick={event => {
          event.preventDefault()
          const action = confirm
          setConfirm(null)
          if (action === 'overwrite') void save()
          else if (action === 'delete') void remove()
        }}>{tx('confirm')}</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={blocker.state === 'blocked'} onOpenChange={open => { if (!open && blocker.state === 'blocked') blocker.reset() }}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{tx('discardTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{tx('discardDescription')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{tx('cancel')}</AlertDialogCancel>
        <AlertDialogAction onClick={() => { if (blocker.state === 'blocked') blocker.proceed() }}>{tx('discard')}</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </section>
}
