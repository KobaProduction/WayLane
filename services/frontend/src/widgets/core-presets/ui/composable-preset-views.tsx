import { coreConfigurationDocumentUrl } from '@/entities/core-config'
import { useMemo, type Dispatch, type SetStateAction } from 'react'
import { Link } from 'react-router'
import type { ColumnDef } from '@tanstack/react-table'
import { Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { CompactIdentifier } from '@/shared/ui/compact-identifier'
import { Input } from '@/shared/ui/input'
import { JsonCodeEditorPanel, CoreEditorDataTable, CoreEditorFormDialog } from '@/features/core-editor'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Badge } from '@/shared/ui/badge'
import { Switch } from '@/shared/ui/switch'
import type { PresetInsertion } from '@/entities/core-preset'
import { CopyButton } from '@/shared/ui/copy-button'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import type {
  Block, BlockEngine, BlockCapabilities, Draft, TlsResource, Impact, ComposableConfirmation, BlockTranslate, ComposableTranslate,
  ComposableReferencePicker, ComposableReferences, useCompositeDraftGuard,
} from './composable-preset-state'

export function useComposableColumns(t: ComposableTranslate, tx: BlockTranslate, setSelectedId: (id: string) => void) {
  return useMemo((): ColumnDef<Block, unknown>[] => [
    { accessorKey: 'name', header: tx('name'), cell: ({ row }) => <span className="break-words font-medium">{row.original.name}</span> },
    { accessorKey: 'kind', header: tx('kind'), cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.kind}</span> },
    { accessorKey: 'engine', header: tx('engine'), cell: ({ row }) => <Badge variant="outline">{row.original.engine}</Badge> },
    { accessorKey: 'revision', header: tx('revision'), cell: ({ row }) => `v${row.original.revision}` },
    { id: 'links', header: tx('dependencies'), cell: ({ row }) => String(row.original.dependencies.length) },
    { id: 'open', header: tx('actions'), cell: ({ row }) => <Button type="button" size="sm" variant="ghost"
      onClick={event => { event.stopPropagation(); setSelectedId(row.original.id) }}>{tx('open')}</Button> },
  ], [t])
}

type ComposableCatalogProps = {
  tx: BlockTranslate
  loading: boolean
  pending: boolean
  canCreate: boolean
  loadError: boolean
  refresh: () => Promise<void>
  openEditor: () => void
  columns: ColumnDef<Block, unknown>[]
  blocks: Block[]
  setSelectedId: (id: string) => void
}

export function ComposablePresetCatalog({ tx, loading, pending, canCreate, loadError, refresh, openEditor, columns, blocks, setSelectedId }: ComposableCatalogProps) {
  return (
    <>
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
    </>
  )
}

type PresetImpactProps = { impact: Impact | null; impactError: boolean; tx: BlockTranslate; t: ComposableTranslate }

function ComposablePresetImpact({ impact, impactError, tx, t }: PresetImpactProps) {
  return (
    <>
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
          {impact.dependent_cores.map(item => <Link key={item.id} to={coreConfigurationDocumentUrl(item.id, 'xray', 'presets')}
            className="min-w-0 rounded-md border p-3 text-sm text-primary hover:bg-muted/40 hover:underline">
            <span className="block break-words font-medium">{item.name}</span>
            <span className="text-xs text-muted-foreground">v{item.revision} · {item.engine === 'xray' ? 'Xray' : 'BlazeCore'}</span>
          </Link>)}
        </div>
      </div>}
    </>}
    </>
  )
}

type ComposableDetailsProps = PresetImpactProps & {
  selected: Block
  canUpdate: boolean
  canDelete: boolean
  pending: boolean
  openEditor: (item: Block) => void
  setConfirm: (value: ComposableConfirmation) => void
}

export function ComposablePresetDetails({ selected, canUpdate, canDelete, pending, openEditor, setConfirm, tx, t, impact, impactError }: ComposableDetailsProps) {
  return (
    <div className="space-y-3 rounded-md border p-3">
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
          <code className="min-w-0 flex-1 break-all">{ref.kind}: <CompactIdentifier value={ref.id} /></code>
          <CopyButton value={`%preset:${ref.kind}:${ref.id}%`} />
        </div>)}
      <ComposablePresetImpact {...{ impact, impactError, tx, t }} />
    </div>
  )
}

export function ComposableTlsResources({ tls, tx }: { tls: TlsResource[]; tx: BlockTranslate }) {
  if (!tls.length) return null
  return (
    <div className="space-y-2 border-t pt-3">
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
    </div>
  )
}

type DraftFieldsProps = {
  draft: Draft
  setDraft: Dispatch<SetStateAction<Draft>>
  capabilities: BlockCapabilities | null
  pending: boolean
  tx: BlockTranslate
  t: ComposableTranslate
}

function ComposableBlockFields({ draft, setDraft, capabilities, pending, tx, t }: DraftFieldsProps) {
  return (
    <>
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
      <PortableBlockChoice {...{ draft, setDraft, capabilities, pending, tx }} />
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
    </>
  )
}

function PortableBlockChoice({ draft, setDraft, capabilities, pending, tx }: Omit<DraftFieldsProps, 't'>) {
  const choices = capabilities?.portable ?? []
  if (draft.engine !== 'any' || !choices.length) return null
  return <label className="block space-y-1 text-sm"><span>{tx('portableTitle')}</span>
    <Select value={choices.some(choice => choice.kind === draft.kind) ? draft.kind : ''}
      disabled={pending} onValueChange={kind => setDraft(value => ({ ...value, kind }))}>
      <SelectTrigger aria-label={tx('portableTitle')}><SelectValue placeholder={tx('portableChoose')} /></SelectTrigger>
      <SelectContent>{choices.map(choice => <SelectItem key={choice.kind} value={choice.kind}>
        {choice.kind} · Xray / BlazeCore
      </SelectItem>)}</SelectContent>
    </Select>
  </label>
}

type ReferenceFieldsProps = {
  picker: ComposableReferencePicker
  references: ComposableReferences
  tls: TlsResource[]
  pending: boolean
  t: ComposableTranslate
  insertReference: () => void
}

function ComposableReferenceFields({ picker, references, tls, pending, t, insertReference }: ReferenceFieldsProps) {
  const { referenceId, setReferenceId, referenceMode, setReferenceMode, referencePointer, setReferencePointer, referencePinned, setReferencePinned } = picker
  const { compatibleBlocks, selectedRefTls, canInsertRef } = references
  return (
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
  )
}

type ComposableEditorProps = DraftFieldsProps & Pick<ReferenceFieldsProps, 'picker' | 'references' | 'tls' | 'insertReference'> & {
  editing: Block | null
  canWrite: boolean
  original: Draft
  closeEditor: () => void
  setConfirm: (value: ComposableConfirmation) => void
  save: () => Promise<void>
}

export function ComposablePresetEditor(props: ComposableEditorProps) {
  const { editing, closeEditor, tx, original, draft, setDraft, canWrite, setConfirm, save, pending } = props
  return (
    <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open) closeEditor() }}
      title={editing ? tx('replaceTitle') : tx('newTitle')} description={tx('writeOnly')}
      showDescription size="lg" inlinePersistValidation={false}
      initialData={original} getCurrentData={() => draft}
      footerExtra={<Button type="button" disabled={!canWrite} onClick={() => editing ? setConfirm('overwrite') : void save()}>
        {pending ? tx('saving') : tx('save')}
      </Button>}>
      <div className="space-y-3">
        <ComposableBlockFields {...props} />
        <div className="min-w-0 space-y-2">
          <p className="text-sm font-medium">{tx('json')}</p>
          <div className="min-w-0 overflow-hidden rounded-md border">
            <JsonCodeEditorPanel value={draft.json} onChange={json => setDraft(value => ({ ...value, json }))}
              readOnly={pending} className="h-[40dvh] min-h-56 sm:h-[50dvh]" />
          </div>
        </div>
        <ComposableReferenceFields {...props} />
        <p className="text-xs text-muted-foreground">{tx('syntaxHelp')}</p>
      </div>
    </CoreEditorFormDialog>
  )
}

type DialogProps = {
  confirm: ComposableConfirmation
  setConfirm: (value: ComposableConfirmation) => void
  blocker: ReturnType<typeof useCompositeDraftGuard>
  pending: boolean
  save: () => Promise<void>
  remove: () => Promise<void>
  tx: BlockTranslate
}

export function ComposablePresetConfirmations({ confirm, setConfirm, blocker, pending, save, remove, tx }: DialogProps) {
  return (
    <>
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
    </>
  )
}
