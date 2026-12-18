import { useTranslation } from 'react-i18next'
import { Badge } from '@/shared/ui/badge'
import type { Lifecycle, Profile } from '../model/blaze-node-profile'
import { blazeReconciliation } from '../model/blaze-reconciliation'

type ReconciliationRow = ReturnType<typeof blazeReconciliation>[number]

const reconciliationKindMessage = {
  runtime: 'nodes.infrastructure.blazeReconciliation.runtime',
  profile: 'nodes.infrastructure.blazeReconciliation.profile',
} as const satisfies Record<ReconciliationRow['kind'], string>

const reconciliationStateMessage = {
  unconfigured: 'nodes.infrastructure.blazeReconciliation.unconfigured',
  pending: 'nodes.infrastructure.blazeReconciliation.pending',
  confirmed: 'nodes.infrastructure.blazeReconciliation.confirmed',
  mismatch: 'nodes.infrastructure.blazeReconciliation.mismatch',
  error: 'nodes.infrastructure.blazeReconciliation.error',
  unknown: 'nodes.infrastructure.blazeReconciliation.unknown',
} as const satisfies Record<ReconciliationRow['state'], string>

export function BlazeReconciliationSummary({ lifecycle, profile }: { lifecycle: Lifecycle; profile: Profile | null }) {
  const { t } = useTranslation()
  const title = t('nodes.infrastructure.blazeReconciliation.title')
  return <section className="space-y-2 rounded-md border p-3 text-sm" aria-label={title} role="status">
    <h3 className="font-medium">{title}</h3>
    <p className="text-xs text-muted-foreground">{t('nodes.infrastructure.blazeReconciliation.description')}</p>
    {blazeReconciliation(lifecycle, profile).map(row => <div key={row.kind} className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>{t(reconciliationKindMessage[row.kind])}</span>
      <Badge variant={row.state === 'error' ? 'red' : 'outline'}>{t(reconciliationStateMessage[row.state])}</Badge>
      {row.state !== 'unconfigured' && <span className="text-xs text-muted-foreground tabular-nums">
        {t('nodes.infrastructure.blazeReconciliation.desired')}: {row.desired ?? '—'} · {t('nodes.infrastructure.blazeReconciliation.applied')}: {row.applied ?? '—'}
      </span>}
      {row.reported && <time dateTime={row.reported} className="text-xs text-muted-foreground">
        {t('nodes.workspace.reportedAt')}: {new Date(row.reported).toLocaleString()}
      </time>}
    </div>)}
  </section>
}
