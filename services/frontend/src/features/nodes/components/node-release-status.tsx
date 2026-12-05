import { Badge } from '@/components/ui/badge'

export type NodeReleaseOperation = {
  operation_id: string | null
  generation: number
  action: 'update' | 'reconnect' | null
  image: string | null
  previous_image: string | null
  status: 'idle' | 'pending' | 'queued' | 'running' | 'succeeded' | 'failed' | 'rolled_back'
  phase: string
  progress: number
  error_code: string | null
  updated_at?: string | null
}

const statuses: Record<NodeReleaseOperation['status'], string> = {
  idle: 'Операций пока нет',
  pending: 'Ожидает выполнения',
  queued: 'В очереди',
  running: 'Выполняется',
  succeeded: 'Завершено по отчёту',
  failed: 'Операция завершилась с ошибкой',
  rolled_back: 'Выполнен откат по отчёту',
}

export function NodeReleaseStatus({ operation }: { operation?: NodeReleaseOperation }) {
  if (!operation) return <p className="text-xs text-muted-foreground">Состояние операции ещё не загружено.</p>
  if (operation.status === 'idle') return <p className="text-xs text-muted-foreground">Операции пока не выполнялись.</p>
  const active = ['pending', 'queued', 'running'].includes(operation.status)
  const variant = operation.status === 'failed' ? 'red' : operation.status === 'succeeded' ? 'green' : 'outline'
  return <div className="space-y-2 rounded-md border p-3 text-xs" aria-live="polite">
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant={variant}>{statuses[operation.status]}</Badge>
      <span className="text-muted-foreground">{operation.action === 'update' ? 'Обновление ПО' : operation.action === 'reconnect' ? 'Переподключение' : 'Операция узла'}</span>
    </div>
    {active && <>
      <p role="status" className="text-muted-foreground">Этап: {operation.phase || '—'}</p>
      <progress aria-label="Этапный прогресс операции Node" className="w-full" max={100} value={operation.progress} />
      <p className="text-muted-foreground">{operation.progress}% этапов выполнено</p>
    </>}
    {operation.updated_at && <p className="text-muted-foreground">{new Date(operation.updated_at).toLocaleString()}</p>}
    <details className="text-muted-foreground"><summary className="cursor-pointer">Подробности операции</summary>
      <div className="mt-1 space-y-1">
        <p>Этап: {operation.phase || '—'} · поколение {operation.generation}</p>
        {operation.image && <p className="break-all font-mono">Цель: {operation.image}</p>}
        {operation.previous_image && <p className="break-all font-mono">Предыдущий образ: {operation.previous_image}</p>}
      </div>
    </details>
    {operation.error_code && <p role="alert" className="text-destructive">Код ошибки: {operation.error_code}</p>}
  </div>
}
