import { useTranslation } from 'react-i18next'
import { Check, CircleAlert, LoaderCircle, X } from 'lucide-react'
import { NODE_CORES } from '@/entities/node'
import { Button } from '@/shared/ui/button'
import { Card, CardContent } from '@/shared/ui/card'
import type { StandaloneCoreId } from '@/entities/node'
import type { Stage } from '@/features/manage-server-runtime'

type Props = { change: { engine: StandaloneCoreId; image?: { tag: string }; current?: { core_version?: string | null }; config?: { name: string } }; stages: Stage[]; failed?: boolean; notice?: string; dismiss?: () => void }

export function CoreChangeProgress({ change, stages, failed, notice, dismiss }: Props) {
  const { t } = useTranslation()
  const stage = stages[stages.length - 1] ?? 'preparing'
  const title = NODE_CORES.find(row => row.id === change.engine)?.name
  const entries = Array.from(new Set(stages))
  return <Card><CardContent className="space-y-3 p-4" role={failed ? 'alert' : 'status'} aria-live="polite">
    <div className="flex items-center gap-2 text-sm font-medium">
      {title} {change.image?.tag ?? change.current?.core_version} {change.config && <span className="truncate text-muted-foreground">· {change.config.name}</span>}
      {dismiss && <Button variant="ghost" className="ms-auto size-7" aria-label={t('close')} onClick={dismiss}><X /></Button>}
    </div>
    <ol className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
      {entries.map(item => <li key={item} className="flex items-center gap-1.5">
        {item !== stage || item === 'complete' ? <Check className="size-4 text-emerald-500" /> :
          failed ? <CircleAlert className="size-4 text-destructive" /> : <LoaderCircle className="size-4 animate-spin text-primary" />}
        {t((['checking', 'restarting', 'checking_state'].includes(item) ? 'power.' : 'coreChange.') + item)}
      </li>)}
    </ol>
    {failed && <p className="text-sm text-destructive">{t(notice ?? 'coreChange.failed')}</p>}
  </CardContent></Card>
}
