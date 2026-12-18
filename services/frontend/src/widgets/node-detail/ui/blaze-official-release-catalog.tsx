import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { type ConfirmedRuntime, type OfficialRelease } from '../model/blaze-release-catalog'
import { receiptAwaitingRead, reviewIsCurrent, useBlazeReleaseSelection } from '../model/use-blaze-release-selection'
import type { BlazeNodePanelState } from '../model/use-blaze-node-panel'

const channelMessage = {
  stable: 'nodes.blazecore.releaseCatalogStable',
  prerelease: 'nodes.blazecore.releaseCatalogPrerelease',
} as const

const availabilityMessage = {
  incompatible_node: 'nodes.blazecore.releaseUnsupported',
  needs_stop: 'nodes.blazecore.releaseCatalogRunningProtected',
  registry_unavailable: 'nodes.blazecore.releaseCatalogRegistryUnavailable',
  unverified: 'nodes.blazecore.releaseCatalogUnverified',
} as const

type View = ReturnType<typeof useBlazeReleaseSelection>

function useLastRuntime(confirmed: ConfirmedRuntime | null) {
  const [last, setLast] = useState<ConfirmedRuntime | null>(null)
  if (confirmed && confirmed !== last) setLast(confirmed)
  return confirmed ?? last
}

function serverPendingVersion(state: BlazeNodePanelState, view: View) {
  const life = state.lifecycle
  if (life?.status !== 'pending' || life.action !== 'deploy') return null
  const tag = view.catalog.value?.releases.find(row => row.image === life.image)?.tag
  return { name: tag ?? life.image, generation: life.generation }
}

function PendingRelease({ state, view }: { state: BlazeNodePanelState; view: View }) {
  const { t } = useTranslation()
  const pending = serverPendingVersion(state, view)
  const { action } = view
  const queued = receiptAwaitingRead(action.receipt, state.lifecycle?.generation) ? action.receipt : null
  if (!pending && !queued) return null
  const generation = pending?.generation ?? queued?.generation
  return <p role="status" className="text-sm">
    {t('nodes.blazecore.releaseCatalogPending')} <bdi className="break-all">{pending?.name ?? queued?.tag}</bdi>
    {generation !== undefined && <> · {t('nodes.blazecore.releaseCatalogGeneration', { generation })}</>}
  </p>
}

function RuntimeReceipt({ state, view }: { state: BlazeNodePanelState; view: View }) {
  const { t } = useTranslation()
  const last = useLastRuntime(view.confirmed)
  if (!last) return <p className="text-sm">{t('nodes.blazecore.releaseCatalogNoReport')}</p>
  const version = last.version ?? view.catalog.value?.historical.find(row => row.image === last.image)?.label ?? last.image
  const message = view.confirmed ? 'nodes.blazecore.releaseCatalogActive' : 'nodes.blazecore.releaseCatalogLastReport'
  return <p className="text-sm">
    {t(message)}: <bdi className="break-all">{version}</bdi> · {t('nodes.blazecore.releaseCatalogGeneration', { generation: last.generation })}
    {' · '}<time dateTime={last.reportedAt}>{new Date(last.reportedAt).toLocaleString()}</time>
    {state.lifecycle?.status === 'stopped' && <> · {t('nodes.blazecore.stopped')}</>}
  </p>
}

function ChannelOptions({ channel, rows }: { channel: OfficialRelease['channel']; rows: OfficialRelease[] }) {
  const { t } = useTranslation()
  const options = rows.filter(row => row.channel === channel)
  return options.length > 0 && <optgroup label={t(channelMessage[channel])}>
    {options.map(row => <option key={row.id} value={row.id} disabled={row.status !== 'selectable'}>{row.tag}</option>)}
  </optgroup>
}

function CatalogVersions({ view, inputId }: { view: View; inputId: string }) {
  const { t } = useTranslation()
  const rows = view.catalog.value?.releases ?? []
  if (rows.length === 0) return null
  return <>
    <label htmlFor={inputId} className="block text-sm">{t('nodes.blazecore.releaseCatalogTitle')}</label>
    <select id={inputId} value={view.selected} onChange={event => view.setSelected(event.target.value)}
      disabled={view.catalog.reading || view.catalog.failed || view.catalog.value?.status === 'unavailable'}
      className="border-input bg-background min-h-10 max-w-full rounded-md border px-3 text-sm">
      <option value="">{t('nodes.blazecore.releaseCatalogChoose')}</option>
      <ChannelOptions channel="stable" rows={rows} />
      <ChannelOptions channel="prerelease" rows={rows} />
    </select>
    {rows.some(row => row.status !== 'selectable') && <ul className="space-y-1 text-xs text-muted-foreground">
      {rows.map(row => row.status === 'selectable' ? null : <li key={row.id}>
        <bdi>{row.tag}</bdi> · {t(channelMessage[row.channel])} · {t(availabilityMessage[row.status])}
      </li>)}
    </ul>}
  </>
}

function HistoricalReleases({ view }: { view: View }) {
  const { t } = useTranslation()
  const historical = view.catalog.value?.historical ?? []
  if (historical.length === 0) return null
  return <details>
    <summary className="cursor-pointer text-sm">{t('nodes.blazecore.releaseCatalogHistorical')}</summary>
    <ul className="space-y-1 text-xs text-muted-foreground">
      {historical.map(row => <li key={row.id} className="break-all"><bdi>{row.label}</bdi> · <bdi>{row.image}</bdi></li>)}
    </ul>
  </details>
}

function CatalogFeedback({ view }: { view: View }) {
  const { t } = useTranslation()
  const { catalog, action } = view
  return <>
    {catalog.reading && <p role="status" className="text-sm">{t('nodes.workspace.loading')}</p>}
    {(catalog.failed || catalog.value?.status === 'unavailable') &&
      <p role="alert" className="text-sm">{t('nodes.blazecore.releaseCatalogUnavailable')}</p>}
    {!catalog.failed && catalog.value?.status === 'partial' &&
      <p role="status" className="text-sm">{t('nodes.blazecore.releaseCatalogPartial')}</p>}
    {!catalog.reading && !catalog.failed && catalog.value?.status === 'ready' && !catalog.value.releases.length &&
      <p role="status" className="text-sm">{t('nodes.blazecore.releaseCatalogEmpty')}</p>}
    {action.result === 'stale' && <p role="alert" className="text-sm">{t('nodes.blazecore.releaseCatalogStale')}</p>}
    {action.result === 'unknown' && <p role="alert" className="text-sm">{t('nodes.blazecore.operationUnknown')}</p>}
    {action.result === 'rejected' && <p role="alert" className="text-sm">{t('nodes.blazecore.saveFailed')}</p>}
  </>
}

function ReviewRelease({ state, view }: { state: BlazeNodePanelState; view: View }) {
  const { t } = useTranslation()
  const { review, setReview, command, action } = view
  const current = reviewIsCurrent(review, command)
  function submit() {
    if (!review || !current) return
    setReview(null)
    void action.submit(review)
  }
  return <AlertDialog open={review !== null} onOpenChange={open => { if (!open) setReview(null) }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{t('nodes.blazecore.deploy')}</AlertDialogTitle>
        <AlertDialogDescription>
          {t('nodes.blazecore.releaseCatalogConfirmation', {
            node: state.node.display_name, version: review?.version.tag, generation: review?.command.expected_generation,
          })}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {!current && <p role="alert" className="text-sm">{t('nodes.blazecore.releaseCatalogStale')}</p>}
      <AlertDialogFooter>
        <AlertDialogCancel>{t('nodes.blazecore.cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={!current || action.sending} onClick={event => { event.preventDefault(); submit() }}>
          {t('nodes.blazecore.confirm')}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

export function BlazeOfficialReleaseCatalog({ state, archiveConfirmed }: {
  state: BlazeNodePanelState; archiveConfirmed: boolean
}) {
  const { t } = useTranslation()
  const inputId = useId()
  const view = useBlazeReleaseSelection(state, archiveConfirmed)
  const { action, command, selection, catalog, setReview } = view
  async function checkAgain() {
    await Promise.all([state.refresh(), catalog.refresh()])
    if (!action.sending) action.setResult(result => result === 'queued' ? result : 'idle')
  }
  return <section className="space-y-2 rounded-md border p-3" aria-label={t('nodes.blazecore.releaseCatalogTitle')}>
    <RuntimeReceipt state={state} view={view} />
    <PendingRelease state={state} view={view} />
    <p className="text-xs text-muted-foreground">{t('nodes.blazecore.releaseCatalogNodeProof')}</p>
    {view.confirmed && <p className="text-xs text-muted-foreground">{t('nodes.blazecore.releaseCatalogRunningReview')}</p>}
    <CatalogVersions view={view} inputId={inputId} />
    <CatalogFeedback view={view} />
    <div className="flex flex-wrap gap-2">
      <Button size="sm" type="button" variant="outline" disabled={catalog.reading || action.sending}
        onClick={() => void checkAgain()}>{t('nodes.blazecore.releaseCatalogRefresh')}</Button>
      {state.canManage && <Button size="sm" type="button" disabled={!command}
        onClick={() => { if (command && selection) setReview({ version: selection, command }) }}>
        {t('nodes.blazecore.deploy')}
      </Button>}
    </div>
    <HistoricalReleases view={view} />
    <ReviewRelease state={state} view={view} />
  </section>
}
