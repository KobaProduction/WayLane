import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import type {
  CoreInstallStatus, CoreNightlyStatus, CoreVersionEvidence, CoreVersionOption, CoreVersionsStatus,
} from '../model/core-versions'

export type CoreVersionSelectionProps = {
  status: CoreVersionsStatus
  versions: readonly CoreVersionOption[]
  selected: string
  select: (id: string) => void
  evidence: CoreVersionEvidence | null
  installStatus: CoreInstallStatus | null
  busy: boolean
  install: (() => void) | null
  refresh: () => void
  canInstall: boolean
  nightly?: CoreNightlyStatus
}

const versionSelectClass = 'border-input bg-background min-h-10 w-full rounded-md border px-3 text-sm'

function VersionEvidence({ evidence }: Pick<CoreVersionSelectionProps, 'evidence'>) {
  const { t } = useTranslation()
  const running = t('nodeCoreVersions.runningVersion')
  const last = t('nodeCoreVersions.lastConfirmed')
  return <>
    <p role="status" aria-label={running}>{running}: <bdi>{evidence?.current ? evidence.version : t('nodeCoreVersions.notConfirmed')}</bdi></p>
    {evidence && !evidence.current && <p className="text-sm text-muted-foreground">{last}: <bdi>{evidence.version}</bdi></p>}
  </>
}

function CatalogFeedback({ status, versions }: Pick<CoreVersionSelectionProps, 'status' | 'versions'>) {
  const { t } = useTranslation()
  if (status === 'loading') return <p role="status">{t('nodeCoreVersions.loading')}</p>
  if (status === 'unavailable') return <p role="alert">{t('nodeCoreVersions.unavailable')}</p>
  if (!versions.length) return <p>{t('nodeCoreVersions.empty')}</p>
  if (!versions.some(row => row.selectable)) return <p>{t('nodeCoreVersions.unsupported')}</p>
  return null
}

function VersionPicker({ status, versions, selected, select, busy }: CoreVersionSelectionProps) {
  const { t } = useTranslation()
  const id = useId()
  const value = versions.some(row => row.id === selected) ? selected : ''
  return <div className="max-w-md space-y-1">
    <label htmlFor={id} className="block text-sm">{t('nodeCoreVersions.version')}</label>
    <select id={id} className={versionSelectClass} value={value}
      disabled={status !== 'ready' || !versions.some(row => row.selectable) || busy}
      onChange={event => select(event.target.value)}>
      <option value="">{t('nodeCoreVersions.choose')}</option>
      {versions.map(row => <option key={row.id} value={row.id} disabled={!row.selectable}>
        {t('nodeCoreVersions.versionOption', { tag: row.tag, channel: t('nodeCoreVersions.channels.' + row.channel) })}
      </option>)}
    </select>
  </div>
}

export function CoreVersionSelection(props: CoreVersionSelectionProps) {
  const { t } = useTranslation()
  const disclosure = useId()
  const { busy, evidence, installStatus, install, refresh, canInstall, status } = props
  return <div className="space-y-3">
    <VersionEvidence evidence={evidence} />
    <VersionPicker {...props} />
    <CatalogFeedback {...props} />
    {status === 'ready' && props.nightly === 'not_published' && <p className="text-sm text-muted-foreground">{t('nodeCoreVersions.noNightly')}</p>}
    {status === 'ready' && props.nightly === 'unavailable' && <p className="text-sm text-muted-foreground">{t('nodeCoreVersions.nightlyUnavailable')}</p>}
    {installStatus && <p role={installStatus === 'unknown' || installStatus === 'failed' ? 'alert' : 'status'} className="text-sm">
      {t('nodeCoreVersions.outcomes.' + installStatus)}
    </p>}
    {canInstall ? <p id={disclosure} className="text-sm text-muted-foreground">{t('nodeCoreVersions.disruption')}</p>
      : <p className="text-sm text-muted-foreground">{t('nodeCoreVersions.readOnly')}</p>}
    <div className="flex flex-wrap gap-2">
      {canInstall && <Button type="button" size="sm" disabled={!install || busy || status !== 'ready'}
        aria-describedby={disclosure} onClick={install ?? undefined}>{t('nodeCoreVersions.install')}</Button>}
      <Button type="button" size="sm" variant="outline" disabled={busy || status === 'loading'}
        onClick={refresh}>{t('nodeCoreVersions.refresh')}</Button>
    </div>
  </div>
}
