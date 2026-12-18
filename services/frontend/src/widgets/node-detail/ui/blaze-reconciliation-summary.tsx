import { useTranslation } from 'react-i18next'
import { Badge } from '@/shared/ui/badge'
import type { Lifecycle, Profile } from '../model/blaze-node-profile'
import { blazeReconciliation } from '../model/blaze-reconciliation'

const scope = 'nodes.infrastructure.blazeReconciliation'

export function BlazeReconciliationSummary({ lifecycle, profile }: { lifecycle: Lifecycle; profile: Profile | null }) {
  const { t } = useTranslation()
  return <section className="space-y-2 rounded-md border p-3 text-sm" aria-label={t(scope + '.title')} role="status">
    <h3 className="font-medium">{t(scope + '.title')}</h3>
    <p className="text-xs text-muted-foreground">{t(scope + '.description')}</p>
    {blazeReconciliation(lifecycle, profile).map(row => <div key={row.kind} className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>{t(scope + '.' + row.kind)}</span>
      <Badge variant={row.state === 'error' ? 'red' : 'outline'}>{t(scope + '.' + row.state)}</Badge>
      {row.state !== 'unconfigured' && <span className="text-xs text-muted-foreground tabular-nums">
        {t(scope + '.desired')}: {row.desired ?? '—'} · {t(scope + '.applied')}: {row.applied ?? '—'}
      </span>}
      {row.reported && <time dateTime={row.reported} className="text-xs text-muted-foreground">
        {t('nodes.workspace.reportedAt')}: {new Date(row.reported).toLocaleString()}
      </time>}
    </div>)}
  </section>
}
