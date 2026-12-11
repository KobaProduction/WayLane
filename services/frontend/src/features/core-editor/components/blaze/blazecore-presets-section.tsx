import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { ColumnDef } from '@tanstack/react-table'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { CoreEditorDataTable } from '@/features/core-editor/components/shared/core-editor-data-table'
import { $fetch } from '@/service/http'

type PresetCandidate = {
  id: string
  name: string
  kind: string
  engine: 'any' | 'xray' | 'blazecore' | 'wg'
  revision: number
  compatible: boolean
  reason: 'engine_mismatch' | 'unsupported_kind' | 'already_bound' | null
}
type Bound = {
  block_id: string
  name: string
  kind: string
  engine: string
  pinned_revision: number | null
  current_revision: number
  stale: boolean
}
type Workspace = { config_id: string; revision: number; candidates: PresetCandidate[]; bindings: Bound[] }
type Preview = {
  config_id: string
  core_revision: number
  block_id: string
  block_revision: number
  block_name: string
  kind: string
  added_entries: Array<{ name: string; kind: string }>
  runtime_state: 'not_queued'
  requires_manual_node_apply: true
}
type TLSResource = { id: string; name: string; revision: number }

/** A binding selector inside the original PasarGuard editor, not another catalog.
 * Secret-bearing block bodies remain encrypted and never enter browser state. */
export function BlazeCorePresetsSection({ configId, revision, canEdit, onSaved, onPendingChange }: {
  configId: string
  revision: number
  canEdit: boolean
  onSaved: () => void
  onPendingChange?: (pending: boolean) => void
}) {
  const { t } = useTranslation()
  const tx = (key: string) => t(`nodes.presets.blocks.${key}`)
  const tr = (key: string, values?: Record<string, string | number>) => t(`coreEditor.blaze.${key}`, values)
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [certificates, setCertificates] = useState<TLSResource[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const [pin, setPin] = useState(true)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [detachId, setDetachId] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [previewLoading, setPreviewLoading] = useState(false)
  const request = useRef(0)
  const endpoint = `/api/core-configurations/blazecore/${configId}/preset-bindings`
  const serverStale = !workspace || workspace.revision !== revision
  const canMutate = canEdit && !serverStale && !loading && !pending && !previewLoading

  const refresh = useCallback(async () => {
    const current = ++request.current
    setLoading(true)
    setError(false)
    setPreview(null)
    try {
      const bindings = await $fetch<Workspace>(endpoint, { retry: 0 })
      const tls = await $fetch<TLSResource[]>('/api/tls-presets', { retry: 0 }).catch(() => [])
      if (current !== request.current) return
      setWorkspace(bindings)
      setCertificates(tls)
    } catch { if (current === request.current) { setError(true); setWorkspace(null); setCertificates([]) } }
    finally { if (current === request.current) setLoading(false) }
  }, [endpoint])

  useEffect(() => { void refresh(); return () => { request.current += 1 } }, [refresh, revision])
  useEffect(() => { onPendingChange?.(pending); return () => { onPendingChange?.(false) } }, [pending, onPendingChange])

  const columns = useMemo((): ColumnDef<PresetCandidate, unknown>[] => [
    { accessorKey: 'name', header: tx('name'), cell: ({ row }) => <span className="break-words font-medium">{row.original.name}</span> },
    { accessorKey: 'kind', header: tx('kind'), cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.kind}</span> },
    { accessorKey: 'engine', header: tx('engine'), cell: ({ row }) => <Badge variant="outline">{row.original.engine}</Badge> },
    { id: 'status', header: tr('presetStatus'), cell: ({ row }) => <span className="text-xs text-muted-foreground">
      {row.original.compatible ? tr('presetCompatible') : tr(`presetReason_${row.original.reason ?? 'unsupported_kind'}`)}
    </span> },
    { id: 'revision', header: tx('revision'), cell: ({ row }) => `v${row.original.revision}` },
  ], [t])
  const selected = workspace?.candidates.find(candidate => candidate.id === selectedId)
  const attached = workspace?.bindings.find(binding => binding.block_id === detachId)
  const input = (block: PresetCandidate) => ({
    expected_revision: revision, block_id: block.id, expected_block_revision: block.revision, pin,
  })

  async function prepare() {
    if (!selected || !selected.compatible || !canMutate) return
    setPreviewLoading(true)
    setPreview(null)
    try {
      const result = await $fetch<Preview>(`${endpoint}/preview`, { method: 'POST', body: input(selected) })
      setPreview(result)
    } catch (reason) {
      const status = (reason as { status?: number }).status
      toast.error(status === 409 ? tr('presetConflict') : tr('presetPreviewRejected'))
    } finally { setPreviewLoading(false) }
  }

  async function attach() {
    if (!preview || !selected || preview.block_id !== selected.id ||
        preview.core_revision !== revision || preview.block_revision !== selected.revision || !canMutate) return
    setPending(true)
    try {
      await $fetch(endpoint, { method: 'POST', body: input(selected) })
      toast.success(tr('presetAttached'))
      setPreview(null)
      setSelectedId('')
      await refresh()
      onSaved()
    } catch (reason) {
      const status = (reason as { status?: number }).status
      toast.error(status === 409 ? tr('presetConflict') : tr('presetPreviewRejected'))
      setPreview(null)
    } finally { setPending(false) }
  }

  async function detach() {
    if (!attached || !canMutate) return
    setPending(true)
    try {
      await $fetch(`${endpoint}/${encodeURIComponent(attached.block_id)}?expected_revision=${revision}`, { method: 'DELETE' })
      toast.success(tr('presetDetached'))
      setDetachId(null)
      await refresh()
      onSaved()
    } catch { toast.error(tr('presetConflict')) }
    finally { setPending(false) }
  }

  return <section className="min-w-0 space-y-4" aria-label={tr('presetPickerTitle')}>
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{tr('presetPickerTitle')}</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">{tr('presetPickerDescription')}</p>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={loading || pending} onClick={() => void refresh()}>
        <RefreshCw className="me-2 size-4" aria-hidden />{tx('reload')}
      </Button>
    </div>
    {loading && <p role="status" className="text-sm text-muted-foreground">{tx('loading')}</p>}
    {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{tr('presetLoadError')}</p>}
    {workspace && !loading && !error && <>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">{tr('presetBoundTitle')}</h3>
        {workspace.bindings.length === 0 && <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">{tr('presetBoundEmpty')}</p>}
        {workspace.bindings.map(binding => <div key={binding.block_id}
          className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border p-3">
          <div className="min-w-0 space-y-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <span className="break-words font-medium">{binding.name}</span>
              <Badge variant="outline">{binding.engine} / {binding.kind}</Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {binding.pinned_revision !== null ? tr('presetPinned', { version: binding.pinned_revision }) : tr('presetFloating')}
              {' · '}{tr('presetCurrent', { version: binding.current_revision })}
            </p>
            {binding.stale && <p role="alert" className="text-xs text-destructive">{tr('presetStale')}</p>}
          </div>
          {canEdit && <Button type="button" size="sm" variant="outline" disabled={!canMutate}
            onClick={() => setDetachId(binding.block_id)}>{tr('presetDetach')}</Button>}
        </div>)}
      </div>
      <div className="space-y-2 border-t pt-4">
        <h3 className="text-sm font-semibold">{tr('presetAvailable')}</h3>
        <CoreEditorDataTable columns={columns} data={workspace.candidates} enableSelection={false}
          getRowId={candidate => candidate.id}
          getSearchableText={candidate => `${candidate.name} ${candidate.engine} ${candidate.kind}`}
          onRowClick={candidate => { setSelectedId(candidate.id); setPreview(null) }} canEditRow={() => false}
          searchPlaceholder={tx('search')} emptyLabel={tx('empty')} />
        {selected && <div className="space-y-3 rounded-md border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="break-words text-sm font-medium">{selected.name}</span>
            <Badge variant="outline">{selected.engine} / {selected.kind} · v{selected.revision}</Badge>
          </div>
          {!selected.compatible && <p role="alert" className="text-xs text-destructive">
            {tr(`presetReason_${selected.reason ?? 'unsupported_kind'}`)}
          </p>}
          {selected.compatible && <>
            <label className="flex items-center justify-between gap-3 rounded-md border p-2 text-sm">
              <span>{tr('presetPin')}</span>
              <Switch checked={pin} disabled={!canMutate} onCheckedChange={value => { setPin(value); setPreview(null) }}
                aria-label={tr('presetPin')} />
            </label>
            <p className="text-xs text-muted-foreground">{tr('presetNoSecrets')}</p>
            <Button type="button" size="sm" disabled={!canMutate} onClick={() => void prepare()}>
              <ShieldCheck className="me-2 size-4" aria-hidden />{previewLoading ? tr('presetPreviewLoading') : tr('presetPreview')}
            </Button>
          </>}
        </div>}
      </div>
      {serverStale && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-xs text-destructive">
        {tr('presetConflict')}
      </p>}
      {certificates.length > 0 && <div className="space-y-2 border-t pt-4">
        <h3 className="text-sm font-semibold">{tx('tlsHeading')}</h3>
        <p className="text-xs text-muted-foreground">{tr('presetTlsHint')}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {certificates.map(cert => <div key={cert.id} className="min-w-0 rounded-md border p-3 text-sm">
            <span className="break-words font-medium">{cert.name} · v{cert.revision}</span>
          </div>)}
        </div>
      </div>}
    </>}
    <Link to="/nodes/presets?section=blocks" className="inline-block text-sm text-primary hover:underline">{tr('presetCatalog')}</Link>
    <AlertDialog open={preview !== null} onOpenChange={open => { if (!open && !pending) setPreview(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('presetAttachConfirm')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('presetAttachExplanation')}</AlertDialogDescription>
      </AlertDialogHeader>
        <div className="space-y-2 rounded-md border p-3 text-sm">
          <p className="font-medium">{preview?.block_name} · v{preview?.block_revision}</p>
          <p className="text-xs text-muted-foreground">{tr('presetPreviewCount', { count: preview?.added_entries.length ?? 0 })}</p>
          {preview?.added_entries.map((entry, index) => <div key={`${index}:${entry.name}`}
            className="flex min-w-0 items-center justify-between gap-3 text-xs">
            <span className="min-w-0 break-all">{entry.name}</span><Badge variant="outline">{entry.kind}</Badge>
          </div>)}
          <p className="text-xs text-muted-foreground">{pin ? tr('presetPin') : tr('presetFloating')}</p>
        </div>
        <AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={!canMutate} onClick={event => { event.preventDefault(); void attach() }}>
            {tr('presetAttach')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={detachId !== null} onOpenChange={open => { if (!open && !pending) setDetachId(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('presetDetachConfirm')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('presetDetachExplanation', { name: attached?.name ?? '' })}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={!canMutate} onClick={event => { event.preventDefault(); void detach() }}>
          {tr('presetDetach')}
        </AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </section>
}
