import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Alert, AlertDescription } from '@/shared/ui/alert'
import { Card, CardContent } from '@/shared/ui/card'
import {
  visibleCoreRelease, type CoreConfigurationEvidence, type CoreInstallStatus, type CoreNightlyStatus, type CoreVersionChannel,
  type CoreVersionEvidence, type CoreVersionOption, type CoreVersionsStatus,
} from '../model/core-versions'
import { CoreConfigurationSummary } from './core-configuration-summary'
import { CoreVersionPicker } from './core-version-picker'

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
  configuration: CoreConfigurationEvidence
  configurationHref?: string
}

function VersionEvidence({ evidence }: Pick<CoreVersionSelectionProps, 'evidence'>) {
  const { t } = useTranslation()
  const running = t('nodeCoreVersions.runningVersion')
  const last = t('nodeCoreVersions.lastConfirmed')
  return <Card className="bg-muted/30">
    <CardContent className="space-y-1 p-4 text-sm">
      <p role="status" aria-label={running}>{running}: <bdi className="font-mono">{evidence?.current ? evidence.version : t('nodeCoreVersions.notConfirmed')}</bdi></p>
      {evidence && !evidence.current && <p className="text-muted-foreground">{last}: <bdi className="font-mono">{evidence.version}</bdi></p>}
    </CardContent>
  </Card>
}

function CatalogFeedback({ status, versions }: Pick<CoreVersionSelectionProps, 'status' | 'versions'>) {
  const { t } = useTranslation()
  if (status === 'loading') return <p role="status">{t('nodeCoreVersions.loading')}</p>
  if (status === 'unavailable') return <Alert variant="destructive">
    <AlertDescription>{t('nodeCoreVersions.unavailable')}</AlertDescription>
  </Alert>
  if (!versions.length) return <p>{t('nodeCoreVersions.empty')}</p>
  if (!versions.some(row => row.selectable)) return <p>{t('nodeCoreVersions.unsupported')}</p>
  return null
}

export function CoreVersionSelection(props: CoreVersionSelectionProps) {
  const { t } = useTranslation()
  const disclosure = useId()
  const { busy, evidence, installStatus, install, refresh, canInstall, status } = props
  const [channel, setChannel] = useState<CoreVersionChannel>('stable')
  const view = visibleCoreRelease(props.versions, channel, props.selected)
  const changeChannel = (value: CoreVersionChannel) => { props.select(''); setChannel(value) }
  return <div className="space-y-4">
    <VersionEvidence evidence={evidence} />
    <CoreVersionPicker view={view} disabled={busy || status !== 'ready'} changeChannel={changeChannel} select={props.select} />
    <CatalogFeedback status={status} versions={view.options} />
    {status === 'ready' && props.nightly === 'not_published' && <p className="text-sm text-muted-foreground">{t('nodeCoreVersions.noNightly')}</p>}
    {status === 'ready' && props.nightly === 'unavailable' && <p className="text-sm text-muted-foreground">{t('nodeCoreVersions.nightlyUnavailable')}</p>}
    {installStatus && <p role={installStatus === 'unknown' || installStatus === 'failed' ? 'alert' : 'status'} className="text-sm">
      {t('nodeCoreVersions.outcomes.' + installStatus)}
    </p>}
    <CoreConfigurationSummary evidence={props.configuration} settingsHref={props.configurationHref} />
    {canInstall ? <p id={disclosure} className="text-sm text-muted-foreground">{t('nodeCoreVersions.disruption')}</p>
      : <p className="text-sm text-muted-foreground">{t('nodeCoreVersions.readOnly')}</p>}
    <div className="flex flex-wrap gap-2 border-t pt-4">
      {canInstall && <Button type="button" size="sm" disabled={!install || !view.selection || busy || status !== 'ready'}
        aria-describedby={disclosure} onClick={install ?? undefined}>{t('nodeCoreVersions.install')}</Button>}
      <Button type="button" size="sm" variant="outline" disabled={busy || status === 'loading'}
        onClick={refresh}>{t('nodeCoreVersions.refresh')}</Button>
    </div>
  </div>
}
