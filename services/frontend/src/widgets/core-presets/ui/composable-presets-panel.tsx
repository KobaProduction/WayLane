import { Button } from '@/shared/ui/button'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import PortablePresetActions from './portable-preset-actions'
import {
  canWriteComposable, composableReferences, insertComposableReference, removeComposableBlock, saveComposableBlock, useComposableCatalog,
  useComposableDraft, useComposableImpact, useComposableReferencePicker, useCompositeDraftGuard,
  type Block, type ComposableConfirmation, type ComposablePresetAccess,
} from './composable-preset-state'
import {
  ComposablePresetCatalog, ComposablePresetConfirmations, ComposablePresetDetails, ComposablePresetEditor, ComposableTlsResources,
  useComposableColumns,
} from './composable-preset-views'

/** One catalog workspace; block bodies are write-only and are never rehydrated from Backend. */
export function ComposablePresetsPanel(access: ComposablePresetAccess) {
  const { canCreate, canUpdate, canDelete } = access
  const { t } = useTranslation()
  const tx = (key: string) => t('nodes.presets.blocks.' + key)
  const { blocks, tls, capabilities, loading, loadError, refresh, capabilitiesState, tlsState, retryCapabilities, retryTls } = useComposableCatalog()
  const [selectedId, setSelectedId] = useState('')
  const { impact, impactError } = useComposableImpact(selectedId, blocks)
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState<ComposableConfirmation>(null)
  const picker = useComposableReferencePicker()
  const { editing, setEditing, draft, setDraft, original, hydrate, clear, dirty } = useComposableDraft()
  const blocker = useCompositeDraftGuard(dirty, pending)
  const columns = useComposableColumns(t, tx, setSelectedId)
  const selected = blocks.find(block => block.id === selectedId)
  const availableCapabilities = capabilitiesState === 'ready' ? capabilities : null
  const portable = availableCapabilities?.portable?.find(item => item.kind === selected?.kind && item.engine === selected?.engine)

  const openEditor = (item?: Block) => {
    hydrate(item)
    picker.reset()
    setEditing(item ?? null)
  }
  const closeEditor = () => {
    if (!pending) clear()
  }
  const references = composableReferences(blocks, tls, editing, draft.engine, picker.referenceId)
  const insertReference = () => insertComposableReference(references, picker, draft.json, setDraft, !pending && editing !== undefined, t)
  const canWrite = capabilitiesState === 'ready' && canWriteComposable(draft, editing, pending, access)
  const effects = { setPending, setSelectedId, refresh, tx }
  const save = () => saveComposableBlock(draft, editing, canWrite, { ...effects, clearEditor: clear })
  const remove = () => {
    setConfirm(null)
    return removeComposableBlock(selected, impact, canDelete && !pending, effects)
  }

  return (
    <section className="min-w-0 space-y-4" data-testid="composable-preset-blocks">
      <ComposablePresetCatalog {...{ tx, loading, pending, canCreate, loadError, refresh, openEditor, columns, blocks, setSelectedId }} />
      <PresetResourcesFeedback {...{ tx, capabilitiesState, tlsState, retryCapabilities, retryTls }} />
      {selected && <ComposablePresetDetails {...{ selected, canUpdate, canDelete, pending, openEditor, setConfirm, tx, t, impact, impactError }} />}
      {selected && portable && <PortablePresetActions key={selected.id + ':' + selected.revision}
        block={selected} capability={portable} canCreate={canCreate && !pending && editing === undefined} tx={tx} />}
      {tlsState === 'ready' && <ComposableTlsResources {...{ tls, tx }} />}
      {editing !== undefined && <ComposablePresetEditor {...{ editing, canWrite, original, draft, setDraft, closeEditor, setConfirm, save,
        capabilities: availableCapabilities, pending, tx, t, picker, references, tls, insertReference }} />}
      <ComposablePresetConfirmations {...{ confirm, setConfirm, blocker, pending, save, remove, tx }} />
    </section>
  )
}

type CatalogState = ReturnType<typeof useComposableCatalog>

function PresetResourcesFeedback({ tx, capabilitiesState, tlsState, retryCapabilities, retryTls }: Pick<CatalogState, 'capabilitiesState' | 'tlsState' | 'retryCapabilities' | 'retryTls'> & { tx: (key: string) => string }) {
  if (capabilitiesState === 'ready' && tlsState === 'ready') return null
  return <section className="space-y-2 text-sm" aria-label={tx('resourceLoadStatus')}>
    {capabilitiesState === 'loading' && <p role="status">{tx('capabilitiesLoading')}</p>}
    {tlsState === 'loading' && <p role="status">{tx('tlsLoading')}</p>}
    {capabilitiesState === 'unavailable' && <div role="alert" className="flex items-center gap-2">
      <span>{tx('capabilitiesUnavailable')}</span>
      <Button variant="outline" size="sm" onClick={() => void retryCapabilities()}>{tx('resourceRetry')}</Button>
    </div>}
    {tlsState === 'unavailable' && <div role="alert" className="flex items-center gap-2">
      <span>{tx('tlsUnavailable')}</span>
      <Button variant="outline" size="sm" onClick={() => void retryTls()}>{tx('resourceRetry')}</Button>
    </div>}
  </section>
}
