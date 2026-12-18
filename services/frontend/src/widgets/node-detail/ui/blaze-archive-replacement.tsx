import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { archiveNodeCapable, archiveReviewCurrent, replacementWriteObserved, type useBlazeArchiveReplacement } from '../model/use-blaze-archive-replacement'
import type { BlazeNodePanelState } from '../model/use-blaze-node-panel'
import type { BlazeReplacement } from '../model/blaze-archive-replacement'

type View = ReturnType<typeof useBlazeArchiveReplacement>
type Props = { state: BlazeNodePanelState; view: View }

const phaseLabel = {
  preparing: 'nodes.blazecore.archiveReplacementPreparing',
  prepared: 'nodes.blazecore.archiveReplacementPrepared',
  confirming: 'nodes.blazecore.archiveReplacementConfirming',
  reconciling: 'nodes.blazecore.archiveReplacementReconciling',
  running: 'nodes.blazecore.archiveReplacementAwaitingProof',
  failed: 'nodes.blazecore.archiveReplacementFailed',
  expired: 'nodes.blazecore.archiveReplacementExpired',
  rolled_back: 'nodes.blazecore.archiveReplacementRolledBack',
  rollback_unknown: 'nodes.blazecore.archiveReplacementRollbackUnknown',
} as const satisfies Record<BlazeReplacement['phase'], string>

const reasonLabel: Record<string, string> = {
  catalog_unavailable: 'nodes.blazecore.archiveReplacementCatalogUnavailable',
  archive_unavailable: 'nodes.blazecore.archiveReplacementArtifactUnavailable',
  archive_digest_mismatch: 'nodes.blazecore.archiveReplacementIntegrity',
  archive_attestation_unverified: 'nodes.blazecore.archiveReplacementIntegrity',
  catalog_changed: 'nodes.blazecore.releaseCatalogStale',
  release_unavailable: 'nodes.blazecore.releaseCatalogStale',
}

function ArchiveBaseline({ baseline }: { baseline: View['baseline'] }) {
  const { t } = useTranslation()
  if (!baseline) return null
  const label = baseline.current ? 'nodes.blazecore.releaseCatalogActive' : 'nodes.blazecore.releaseCatalogLastReport'
  return <p className="text-sm">
    {t(label)}: <bdi className="break-all">{baseline.version ?? baseline.image}</bdi>
    {' · '}{t('nodes.blazecore.archiveReplacementBase', { generation: baseline.generation, revision: baseline.profileRevision })}
  </p>
}

function PreparationDeadline({ operation }: { operation: BlazeReplacement }) {
  const { t } = useTranslation()
  if (operation.phase !== 'prepared') return null
  const date = new Date(operation.expires_at).toLocaleString()
  return <time className="text-xs text-muted-foreground" dateTime={operation.expires_at}>{t('managementReview.expiry', { date })}</time>
}

function OperationProof({ state, view }: Props) {
  const { t } = useTranslation()
  const operation = view.current
  if (!operation) return null
  const label = view.accepted ? 'nodes.blazecore.archiveReplacementRunning' : phaseLabel[operation.phase]
  const reconciliation = operation.phase === 'rolled_back' || operation.phase === 'rollback_unknown'
  const reason = operation.reason && Object.prototype.hasOwnProperty.call(reasonLabel, operation.reason) ? reasonLabel[operation.reason] : undefined
  return <section className="space-y-1 rounded-md border p-2" aria-label={t('nodes.blazecore.archiveReplacementOperation')} role="status">
    <p>{t(label)} {!reconciliation && <bdi>{operation.version}</bdi>}</p>
    <ArchiveBaseline baseline={view.baseline} />
    {!view.baseline && <p className="text-xs text-muted-foreground">
      {t('nodes.blazecore.archiveReplacementBase', { generation: operation.base_generation, revision: operation.base_profile_revision })}
    </p>}
    {operation.phase === 'rolled_back' && !view.rollbackConfirmed &&
      <p className="text-sm">{t('nodes.blazecore.archiveReplacementAwaitingProof')}</p>}
    <PreparationDeadline operation={operation} />
    {reason && <p className="text-sm">{t(reason)}</p>}
    {operation.phase === 'prepared' && !operation.activation_ready &&
      <p className="text-sm">{t('nodes.blazecore.archiveReplacementActivationBlocked')}</p>}
    {view.accepted && !state.profile?.configured &&
      <p className="text-sm">{t('nodes.blazecore.archiveReplacementNoPublicProfile')}</p>}
  </section>
}

function ArchiveVersionPicker({ view }: { view: View }) {
  const { t } = useTranslation()
  const selectionId = useId()
  const rows = view.reads.catalog.value?.releases ?? []
  if (rows.length === 0) return null
  return <>
    <label htmlFor={selectionId} className="block text-sm">{t('nodes.blazecore.archiveReplacementVersion')}</label>
    <select id={selectionId} value={view.selectedId} disabled={view.reads.catalog.pending || view.reads.catalog.failed}
      className="border-input bg-background min-h-10 max-w-full rounded-md border px-3 text-sm"
      onChange={event => view.setSelectedId(event.target.value)}>
      <option value="">{t('nodes.blazecore.releaseCatalogChoose')}</option>
      {rows.map(row => <option key={row.id} value={row.id} disabled={row.status !== 'preparable' || row.archive_digest === view.activeDigest}>{row.tag}</option>)}
    </select>
    {rows.some(row => row.status !== 'preparable') &&
      <p className="text-xs text-muted-foreground">{t('nodes.blazecore.archiveReplacementUnsupported')}</p>}
  </>
}

function ArchiveReadFeedback({ state, view }: Props) {
  const { t } = useTranslation()
  const { catalog, operation } = view.reads
  const { result } = view.write
  const unavailable = catalog.failed || catalog.value?.status === 'unavailable'
  const empty = !catalog.pending && !unavailable && !catalog.value?.releases.length
  return <>
    {!archiveNodeCapable(state) && <p className="text-sm">{t('nodes.blazecore.archiveReplacementUnsupported')}</p>}
    {(catalog.pending || operation.pending) && <p role="status" className="text-sm">{t('nodes.workspace.loading')}</p>}
    {unavailable && <p role="alert" className="text-sm">{t('nodes.blazecore.archiveReplacementCatalogUnavailable')}</p>}
    {empty && <p className="text-sm">{t('nodes.blazecore.archiveReplacementEmpty')}</p>}
    {operation.failed && <p role="alert" className="text-sm">{t('nodes.blazecore.archiveReplacementReadFailed')}</p>}
    {result === 'unknown' && <p role="alert" className="text-sm">{t('nodes.blazecore.operationUnknown')}</p>}
    {result === 'stale' && <p role="alert" className="text-sm">{t('nodes.blazecore.releaseCatalogStale')}</p>}
    {result === 'rejected' && <p role="alert" className="text-sm">{t('nodes.blazecore.saveFailed')}</p>}
  </>
}

function ArchiveReviewDialog({ state, view }: Props) {
  const { t } = useTranslation()
  const { review, setReview, write } = view
  const isConfirm = review?.kind === 'confirm'
  const current = archiveReviewCurrent(review, view)
  const title = isConfirm ? 'nodes.blazecore.archiveReplacementConfirm' : 'nodes.blazecore.archiveReplacementPrepare'
  const disclosure = isConfirm ? 'nodes.blazecore.archiveReplacementDisruption' : 'nodes.blazecore.archiveReplacementPrepareDisclosure'
  function submit() {
    if (!review || !archiveReviewCurrent(review, view)) return
    setReview(null)
    void write.send(review)
  }
  return <AlertDialog open={review !== null} onOpenChange={open => { if (!open) setReview(null) }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{t(title)}</AlertDialogTitle>
        <AlertDialogDescription>{t(disclosure)}</AlertDialogDescription>
      </AlertDialogHeader>
      {review && <p className="text-sm">{state.node.display_name}: <bdi>{review.kind === 'prepare' ? review.selection.tag : review.receipt.version}</bdi>
        {' · '}<bdi className="break-all">{review.kind === 'prepare' ? review.command.expected_digest : review.receipt.archive_digest}</bdi>
      </p>}
      {review?.kind === 'confirm' && <PreparationDeadline operation={review.receipt} />}
      {!current && <p role="alert" className="text-sm">{t('nodes.blazecore.releaseCatalogStale')}</p>}
      <AlertDialogFooter>
        <AlertDialogCancel>{t('nodes.blazecore.cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={!current || write.busy} onClick={event => { event.preventDefault(); submit() }}>
          {t('nodes.blazecore.confirm')}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

function ArchiveActions({ state, view }: Props) {
  const { t } = useTranslation()
  const { reads, write, selected, preparation, confirmation, setReview } = view
  async function checkAgain() {
    const fresh = await reads.refreshAll()
    if (!fresh || write.busy) return
    if (write.result !== 'unknown' || replacementWriteObserved(write.attempt, fresh.value)) write.setResult('idle')
  }
  return <div className="flex flex-wrap gap-2">
    <Button size="sm" type="button" variant="outline" disabled={reads.operation.pending || write.busy}
      onClick={() => void checkAgain()}>{t('nodes.blazecore.archiveReplacementRefresh')}</Button>
    {state.canManage && <Button size="sm" type="button" disabled={!preparation}
      onClick={() => { if (preparation && selected) setReview({ kind: 'prepare', selection: selected, command: preparation }) }}>
      {t('nodes.blazecore.archiveReplacementPrepare')}
    </Button>}
    {state.canManage && view.current?.phase === 'prepared' && <Button size="sm" type="button" disabled={!confirmation}
      onClick={() => { if (confirmation) setReview({ kind: 'confirm', receipt: confirmation }) }}>
      {t('nodes.blazecore.archiveReplacementConfirm')}
    </Button>}
  </div>
}

export function BlazeArchiveReplacement({ state, view }: Props) {
  const { t } = useTranslation()
  return <section className="space-y-2 rounded-md border p-3" aria-label={t('nodes.blazecore.archiveReplacementProvider')}>
    <h3 className="text-sm font-semibold">{t('nodes.blazecore.archiveReplacementProvider')}</h3>
    <p className="text-xs text-muted-foreground">{t('nodes.blazecore.archiveReplacementPrepareDisclosure')}</p>
    <ArchiveVersionPicker view={view} />
    <ArchiveReadFeedback state={state} view={view} />
    <OperationProof state={state} view={view} />
    <ArchiveActions state={state} view={view} />
    <ArchiveReviewDialog state={state} view={view} />
  </section>
}
