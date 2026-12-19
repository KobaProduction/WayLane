import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Button } from '@/shared/ui/button'
import { Card, CardContent } from '@/shared/ui/card'
import type { CoreConfigurationEvidence } from '../model/core-versions'

const configurationLabels = {
  loading: 'nodeCoreVersions.configurationLoading',
  unavailable: 'nodeCoreVersions.configurationUnavailable',
  notAssigned: 'nodeCoreVersions.configurationNotAssigned',
  onNode: 'nodeCoreVersions.configurationOnNode',
} as const

export function CoreConfigurationSummary({ evidence, settingsHref }: { evidence: CoreConfigurationEvidence; settingsHref?: string }) {
  const { t } = useTranslation()
  return <Card className="bg-muted/30">
    <CardContent className="space-y-2 p-4 text-sm">
      <dl className="space-y-1">
        <dt className="font-medium">{t('nodeCoreVersions.configuration')}</dt>
        <dd className="break-all text-muted-foreground" aria-live="polite">
          {evidence.status === 'assigned'
            ? <><bdi className="font-mono">{evidence.id}</bdi>{evidence.revision !== undefined && <> · {t('nodeCoreVersions.configurationRevision', { revision: evidence.revision })}</>}</>
            : t(configurationLabels[evidence.status])}
        </dd>
      </dl>
      <p className="text-xs text-muted-foreground">{t('nodeCoreVersions.configurationPreserved')}</p>
      {settingsHref && <Button asChild size="sm" variant="link" className="h-auto p-0">
        <Link to={settingsHref}>{t('nodeCoreVersions.openConfiguration')}</Link>
      </Button>}
    </CardContent>
  </Card>
}
