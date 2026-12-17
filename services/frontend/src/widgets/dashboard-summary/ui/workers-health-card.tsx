import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/shared/ui/card'
import { Skeleton } from '@/shared/ui/skeleton'
import { TutorialLink } from '@/shared/ui/tutorial-link'
import { DOCUMENTATION } from '@/shared/config/Project'
import { cn } from '@/shared/lib/utils'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useGetWorkersHealth, type GetWorkersHealthQueryResult } from '@/shared/api/generated'
import { ChevronDown, ChevronRight, Clock, Server, ServerCog } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

type WorkerStatusVariant = 'green' | 'yellow' | 'red' | 'blue' | 'blank'

const statusLabelMap: Record<string, { label: string; variant: WorkerStatusVariant }> = {
  healthy: { label: 'Healthy', variant: 'green' },
  ok: { label: 'Healthy', variant: 'green' },
  running: { label: 'Running', variant: 'green' },
  available: { label: 'Available', variant: 'green' },
  degraded: { label: 'Degraded', variant: 'yellow' },
  warning: { label: 'Warning', variant: 'yellow' },
  unavailable: { label: 'Unavailable', variant: 'red' },
  error: { label: 'Error', variant: 'red' },
  down: { label: 'Down', variant: 'red' },
}

const normalizeStatus = (status?: string) => (status || 'unknown').toLowerCase().trim()

const formatResponseTime = (value?: number | null) => {
  if (value === null || value === undefined) return '--'
  if (Number.isNaN(value)) return '--'
  return `${Math.round(value)} ms`
}

const dotClassMap: Record<WorkerStatusVariant, string> = {
  green: 'bg-emerald-500/80',
  yellow: 'bg-amber-500/80',
  red: 'bg-rose-500/80',
  blue: 'bg-blue-500/80',
  blank: 'bg-muted-foreground/40',
}

type WorkerHealth = GetWorkersHealthQueryResult
type WorkerEntry = WorkerHealth['scheduler'] | WorkerHealth['node'] | undefined
type WorkersTranslation = ReturnType<typeof useTranslation>['t']

function workerEntry(entry: WorkerEntry) {
  const status = normalizeStatus(entry?.status)
  const meta = statusLabelMap[status] ?? { label: entry?.status || 'Unknown', variant: 'blank' as const }
  return {
    status, meta, response: entry?.response_time_ms, error: entry?.error,
  }
}

function workersSummary(scheduler: WorkerEntry, node: WorkerEntry, t: WorkersTranslation): { label: string; variant: WorkerStatusVariant } {
  const statuses = [normalizeStatus(scheduler?.status), normalizeStatus(node?.status)]
  if (!scheduler && !node) return { label: t('workersHealth.status.unknown', { defaultValue: 'Unknown' }), variant: 'blank' }
  if (statuses.includes('unavailable')) return { label: t('workersHealth.status.unavailable', { defaultValue: 'Unavailable' }), variant: 'red' }
  if (statuses.some(status => status === 'degraded' || status === 'warning')) {
    return { label: t('workersHealth.status.degraded', { defaultValue: 'Degraded' }), variant: 'yellow' }
  }
  if (statuses.some(status => status === 'error' || status === 'down')) {
    return { label: t('workersHealth.status.error', { defaultValue: 'Error' }), variant: 'red' }
  }
  return { label: t('workersHealth.status.healthy', { defaultValue: 'Healthy' }), variant: 'green' }
}

function useWorkersHealthData() {
  const [pauseRefetch, setPauseRefetch] = useState(false)
  const result = useGetWorkersHealth({ query: { refetchInterval: pauseRefetch ? false : 5000, retry: false } })
  const rawScheduler = result.data?.scheduler
  const rawNode = result.data?.node
  const scheduler = workerEntry(rawScheduler)
  const node = workerEntry(rawNode)
  const unavailable = [scheduler.status, node.status].includes('unavailable')
  useEffect(() => {
    if (!pauseRefetch && unavailable) setPauseRefetch(true)
  }, [unavailable, pauseRefetch])
  return {
    scheduler, node, rawScheduler, rawNode, ...result,
    workersDisabled: scheduler.status === 'disabled' && node.status === 'disabled',
    natsDisabled: [scheduler.error, node.error].some(error => error?.toLowerCase().includes('nats is disabled')),
  }
}

function WorkersHeader({ model, dir, isCollapsed, toggle }: {
  model: ReturnType<typeof useWorkersHealthData>; dir: string; isCollapsed: boolean; toggle: () => void
}) {
  const { t } = useTranslation()
  const { rawScheduler: scheduler, rawNode: node } = model
  const summaryStatus = workersSummary(scheduler, node, t)
  return (
    <CardHeader className="p-2">
      <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-2 p-2 text-left sm:items-center">
          <div className="bg-primary/10 rounded-md p-1.5">
            <ServerCog className="text-primary h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className={cn('flex items-center gap-1', dir === 'rtl' && 'justify-end')}>
              <CardTitle className={cn(dir === 'rtl' && 'text-right', 'truncate text-sm font-semibold')}>{t('workersHealth.title', { defaultValue: 'Workers Health' })}</CardTitle>
              <TutorialLink href={DOCUMENTATION} />
            </div>
            <p className="text-muted-foreground truncate text-xs">{t('workersHealth.subtitle', { defaultValue: 'Scheduler and node worker status' })}</p>
          </div>
        </div>
        <Button
          variant="ghost"
          className="h-auto w-full px-2 py-2 sm:w-auto"
          onClick={() => toggle()}
          aria-label={t('workersHealth.toggle', { defaultValue: 'Toggle details' })}
        >
          <div className="text-muted-foreground flex w-full items-center justify-between gap-2 text-xs sm:justify-end">
            <div className="flex items-center gap-2">
              <Badge variant={summaryStatus.variant}>{summaryStatus.label}</Badge>
              <div className="flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" />
                <span dir="ltr">{formatResponseTime(scheduler?.response_time_ms ?? node?.response_time_ms ?? null)}</span>
              </div>
            </div>
            {isCollapsed ? <ChevronRight className={cn('h-4 w-4', dir === 'rtl' && 'rotate-180')} /> : <ChevronDown className="h-4 w-4" />}
          </div>
        </Button>
      </div>
    </CardHeader>
  )
}

function WorkerStatusDetail({ label, item, Icon }: {
  label: string; item: ReturnType<typeof workerEntry>; Icon: typeof ServerCog
}) {
  const { t } = useTranslation()
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
      <div className="flex items-center gap-2">
        <Icon className="text-muted-foreground h-3.5 w-3.5" />
        <span className="font-medium">{label}</span>
        <Badge variant={item.meta.variant}>{t(`workersHealth.status.${item.status}`, { defaultValue: item.meta.label })}</Badge>
      </div>
      <div className="text-muted-foreground flex items-center gap-1">
        <Clock className="h-3.5 w-3.5" />
        <span dir="ltr">{formatResponseTime(item.response)}</span>
      </div>
    </div>
    {item.error && <div className="text-muted-foreground px-1 text-xs">{item.error}</div>}
  </>
}

function WorkerStatusDot({ variant, label }: { variant: WorkerStatusVariant; label: string }) {
  return <div className="flex items-center gap-1">
    <span className={cn('h-2 w-2 rounded-full', dotClassMap[variant])} />
    <span className="text-muted-foreground">{label}</span>
  </div>
}

function WorkerHealthDetails({ model, collapsed }: { model: ReturnType<typeof useWorkersHealthData>; collapsed: boolean }) {
  const { t } = useTranslation()
  const schedulerLabel = t('workersHealth.scheduler', { defaultValue: 'Scheduler' })
  const nodeLabel = t('workersHealth.node', { defaultValue: 'Node Worker' })
  if (model.isLoading) return <div className="space-y-2">
    <Skeleton className="h-8 w-full" />
    {!collapsed && <Skeleton className="h-8 w-full" />}
  </div>
  if (model.isError) return <div className="border-destructive/30 bg-destructive/10 text-destructive rounded-md border px-3 py-2 text-xs">
    {t('workersHealth.error', { defaultValue: 'Unable to load worker health.' })}
  </div>
  return <div className="space-y-2">
    {collapsed ? <div className="bg-muted/30 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <WorkerStatusDot variant={model.scheduler.meta.variant} label={schedulerLabel} />
        <WorkerStatusDot variant={model.node.meta.variant} label={nodeLabel} />
      </div>
    </div> : <div className="space-y-2">
      <WorkerStatusDetail label={schedulerLabel} item={model.scheduler} Icon={ServerCog} />
      <WorkerStatusDetail label={nodeLabel} item={model.node} Icon={Server} />
    </div>}
  </div>
}

export default function WorkersHealthCard() {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const [isCollapsed, setIsCollapsed] = useState(true)
  const model = useWorkersHealthData()
  if (!model.isLoading && !model.isError && model.workersDisabled) return null
  return (
    <Card className="bg-card/80 border" dir={dir}>
      <WorkersHeader model={model} dir={dir} isCollapsed={isCollapsed} toggle={() => setIsCollapsed(prev => !prev)} />
      <CardContent className="space-y-3 px-4">
        <WorkerHealthDetails model={model} collapsed={isCollapsed} />
        {model.natsDisabled && (
          <div className={cn('rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700', 'dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200')}>
            {t('workersHealth.natsDisabled', { defaultValue: 'NATS is disabled. Worker health checks are unavailable.' })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
