import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { useBeforeUnload, useBlocker } from 'react-router'
import type { useTranslation } from 'react-i18next'
import { insertPresetAtPointer, type PresetInsertion, type ProtectedReference } from '@/entities/core-preset'
import { $fetch } from '@/shared/api/http'
import { toast } from 'sonner'

export type BlockEngine = 'any' | 'xray' | 'blazecore' | 'wg'
export type Block = { id: string; name: string; kind: string; engine: BlockEngine; schema_version: number;
  revision: number; dependencies: Array<{ kind: 'block' | 'tls'; id: string }> }
export type TlsResource = { id: string; name: string; revision: number; fingerprint_sha256: string }
export type Impact = { dependent_blocks: Block[]; dependent_cores: Array<{id: string; name: string; revision: number; engine?: 'xray'}>;
  count: number; runtime_state: 'not_queued'; requires_node_apply: boolean }
export type Draft = { name: string; engine: BlockEngine; kind: string; json: string }
export type PortableCapability = { kind: string; engine: 'any'
  blazecore: { slot: string; shape: 'object' | 'array' | 'string'; mode: 'merge' | 'replace'; revision_model: 'pinned-or-floating' }
  xray: { kind: 'reality' | 'vless' | 'routing'; revision_model: 'pinned-only' } }
export type BlockCapabilities = { blazecore: Array<{ kind: string; shape: 'object' | 'array' }>;
  portable?: PortableCapability[]; blazecore_default_kind: string; revision_model: string; requires_manual_node_apply: boolean }
const emptyDraft = (): Draft => ({ name: '', engine: 'any', kind: 'proxy-users', json: '{\n  \n}' })
const endpoint = '/api/composable-presets'

export type ComposablePresetAccess = { canCreate: boolean; canUpdate: boolean; canDelete: boolean }
export type ComposableTranslate = ReturnType<typeof useTranslation>['t']
export type BlockTranslate = (key: string) => string
export type BlockEditing = Block | null | undefined
export type ComposableConfirmation = 'overwrite' | 'delete' | null

async function loadBlockCatalog(apply: (blocks: Block[], certificates: TlsResource[], manifest: BlockCapabilities | null) => void, setLoading: (next: boolean) => void, setLoadError: (next: boolean) => void) {
  setLoading(true)
  setLoadError(false)
  try {
    const [items, certificates, manifest] = await Promise.all([
      $fetch<Block[]>(endpoint, { retry: 0 }),
      $fetch<TlsResource[]>('/api/tls-presets', { retry: 0 }).catch(() => []),
      $fetch<BlockCapabilities>(endpoint + '/capabilities', { retry: 0 }).catch(() => null),
    ])
    apply(items, certificates, manifest)
  } catch {
    setLoadError(true)
  } finally {
    setLoading(false)
  }
}

export function useComposableCatalog() {
  const [blocks, setBlocks] = useState<Block[]>([])
  const [tls, setTls] = useState<TlsResource[]>([])
  const [capabilities, setCapabilities] = useState<BlockCapabilities | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const refresh = useCallback(() => loadBlockCatalog((items, certificates, manifest) => {
    setBlocks(items)
    setTls(certificates)
    setCapabilities(manifest)
  }, setLoading, setLoadError), [])
  useEffect(() => { void refresh() }, [refresh])

  return { blocks, tls, capabilities, loading, loadError, refresh }
}

function listenToImpact(selectedId: string, setImpact: (value: Impact | null) => void, setImpactError: (value: boolean) => void) {
  if (!selectedId) {
    setImpact(null)
    return
  }
  let cancelled = false
  setImpact(null)
  setImpactError(false)
  void $fetch<Impact>(endpoint + '/' + selectedId + '/impact', { retry: 0 })
    .then(result => { if (!cancelled) setImpact(result) })
    .catch(() => { if (!cancelled) setImpactError(true) })
  return () => { cancelled = true }
}

export function useComposableImpact(selectedId: string, blocks: Block[]) {
  const [impact, setImpact] = useState<Impact | null>(null)
  const [impactError, setImpactError] = useState(false)
  useEffect(() => listenToImpact(selectedId, setImpact, setImpactError), [selectedId, blocks])
  return { impact, impactError }
}

export function useComposableDraft() {
  const [editing, setEditing] = useState<BlockEditing>(undefined)
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [original, setOriginal] = useState<Draft>(emptyDraft)
  const hydrate = (item?: Block) => {
    const value = item ? { name: item.name, engine: item.engine, kind: item.kind, json: '' } : emptyDraft()
    setDraft(value)
    setOriginal(value)
  }
  const clear = () => {
    setEditing(undefined)
    setDraft(emptyDraft())
    setOriginal(emptyDraft())
  }
  const dirty = editing !== undefined && JSON.stringify(draft) !== JSON.stringify(original)
  return { editing, setEditing, draft, setDraft, original, hydrate, clear, dirty }
}

export function useCompositeDraftGuard(dirty: boolean, pending: boolean) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search))
  useBeforeUnload(useCallback(event => {
    if (dirty || pending) { event.preventDefault(); event.returnValue = '' }
  }, [dirty, pending]))

  return blocker
}

export function useComposableReferencePicker() {
  const [referenceId, setReferenceId] = useState('')
  const [referenceMode, setReferenceMode] = useState<PresetInsertion>('merge')
  const [referencePointer, setReferencePointer] = useState('')
  const [referencePinned, setReferencePinned] = useState(false)
  const reset = () => {
    setReferenceId('')
    setReferenceMode('merge')
    setReferencePointer('')
    setReferencePinned(false)
  }
  return { referenceId, setReferenceId, referenceMode, setReferenceMode, referencePointer, setReferencePointer, referencePinned, setReferencePinned, reset }
}

export type ComposableReferencePicker = ReturnType<typeof useComposableReferencePicker>

export function composableReferences(blocks: Block[], tls: TlsResource[], editing: BlockEditing, engine: BlockEngine, referenceId: string) {
  const compatibleBlocks = blocks.filter(block => block.id !== editing?.id &&
    (block.engine === 'any' || (engine !== 'any' && block.engine === engine)))
  const selectedRefBlock = referenceId.startsWith('block:')
    ? compatibleBlocks.find(block => block.id === referenceId.slice(6)) : null
  const selectedRefTls = referenceId.startsWith('tls:')
    ? tls.find(resource => resource.id === referenceId.slice(4)) : null
  const canInsertRef = !!selectedRefBlock || !!selectedRefTls
  return { compatibleBlocks, selectedRefBlock, selectedRefTls, canInsertRef }
}

export type ComposableReferences = ReturnType<typeof composableReferences>

export function insertComposableReference(
  { selectedRefBlock, selectedRefTls, canInsertRef }: ComposableReferences,
  { referencePinned, referenceMode, referencePointer }: ComposableReferencePicker,
  jsonDraft: string,
  setDraft: Dispatch<SetStateAction<Draft>>,
  permitted: boolean,
  t: ComposableTranslate,
) {
  if (!canInsertRef || !permitted) return
  const ref: ProtectedReference = selectedRefBlock
    ? { kind: 'block', id: selectedRefBlock.id, revision: referencePinned ? selectedRefBlock.revision : null }
    : { kind: 'tls', id: selectedRefTls!.id, revision: referencePinned ? selectedRefTls!.revision : null }
  try {
    const json = insertPresetAtPointer(jsonDraft, ref, referenceMode, referencePointer.trim())
    setDraft(old => ({ ...old, json }))
  } catch { toast.error(t('coreEditor.blaze.presetInsertError')) }
}

export function canWriteComposable(draft: Draft, editing: BlockEditing, pending: boolean, { canCreate, canUpdate }: ComposablePresetAccess) {
  return !!draft.name.trim() && !!draft.kind.trim() && !!draft.json.trim() &&
    !pending && (editing === null ? canCreate : canUpdate)
}

type ActionEffects = { setPending: (next: boolean) => void; setSelectedId: (next: string) => void; refresh: () => Promise<void>; tx: BlockTranslate }

function submitBlockWrite(editing: Block | null, draft: Draft, document: unknown) {
  return $fetch<Block>(editing ? endpoint + '/' + editing.id : endpoint, {
    method: editing ? 'PUT' : 'POST',
    body: {
      name: draft.name.trim(), engine: draft.engine, kind: draft.kind.trim(),
      schema_version: 1, document,
      ...(editing ? { expected_revision: editing.revision } : {}),
    },
  })
}

async function applyBlockWrite(editing: Block | null, draft: Draft, document: unknown, effects: ActionEffects & { clearEditor: () => void }) {
  const { setPending, setSelectedId, clearEditor, refresh, tx } = effects
  setPending(true)
  try {
    const response = await submitBlockWrite(editing, draft, document)
    clearEditor()
    setSelectedId(response.id)
    toast.success(tx('saved'))
    await refresh()
  } catch (error) {
    const status = (error as { status?: number }).status
    toast.error(status === 409 ? tx('conflict') : tx('saveError'))
  } finally { setPending(false) }
}

export async function saveComposableBlock(draft: Draft, editing: BlockEditing, canWrite: boolean, effects: ActionEffects & { clearEditor: () => void }) {
  if (!canWrite || editing === undefined) return
  let document: unknown
  try { document = JSON.parse(draft.json) }
  catch { toast.error(effects.tx('jsonError')); return }
  await applyBlockWrite(editing, draft, document, effects)
}

export async function removeComposableBlock(selected: Block | undefined, impact: Impact | null, permitted: boolean, effects: ActionEffects) {
  if (!selected || !permitted || (impact?.count ?? 1) > 0) return
  const { setPending, setSelectedId, refresh, tx } = effects
  setPending(true)
  try {
    await $fetch(endpoint + '/' + selected.id + '?expected_revision=' + selected.revision, { method: 'DELETE' })
    setSelectedId('')
    toast.success(tx('deleted'))
    await refresh()
  } catch { toast.error(tx('conflict')) }
  finally { setPending(false) }
}
