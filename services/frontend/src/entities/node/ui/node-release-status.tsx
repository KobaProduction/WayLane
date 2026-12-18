import { useTranslation } from 'react-i18next'

import { Badge } from '@/shared/ui/badge'

import { nodeOperationIsActive, type NodeOperationStatus, type NodeReleaseOperation } from '../model/node-lifecycle-operation'

const statusKeys = {
  pending: 'nodeReleaseOperation.status.pending',
  queued: 'nodeReleaseOperation.status.queued',
  running: 'nodeReleaseOperation.status.running',
  succeeded: 'nodeReleaseOperation.status.succeeded',
  failed: 'nodeReleaseOperation.status.failed',
  rolled_back: 'nodeReleaseOperation.status.rolledBack',
} satisfies Record<Exclude<NodeOperationStatus, 'idle'>, string>

const actionKeys = {
  update: 'nodeReleaseOperation.action.update',
  reconnect: 'nodeReleaseOperation.action.reconnect',
} satisfies Record<NonNullable<NodeReleaseOperation['action']>, string>

function NodeOperationHeader({ status, action }: { status: keyof typeof statusKeys; action: NodeReleaseOperation['action'] }) {
  const { t } = useTranslation()
  const variant = status === 'failed' ? 'red' : status === 'succeeded' ? 'green' : 'outline'
  const title = action ? actionKeys[action] : undefined
  return <div className="flex flex-wrap items-center gap-2">
    <Badge variant={variant}>{t(statusKeys[status])}</Badge>
    <span className="text-muted-foreground">{t(title ?? 'nodeReleaseOperation.action.generic')}</span>
  </div>
}

function NodeOperationProgress({ operation }: { operation: NodeReleaseOperation }) {
  const { t, i18n } = useTranslation()
  if (!nodeOperationIsActive(operation.status)) return null
  const { phase, progress } = operation
  const percent = new Intl.NumberFormat(i18n.resolvedLanguage, { style: 'percent' })
  return <>
    <p role="status" className="text-muted-foreground">{t('nodeReleaseOperation.phase', { phase: phase || '—' })}</p>
    {progress !== null && <>
      <progress aria-label={t('nodeReleaseOperation.progressLabel')} className="w-full" max={100} value={progress} />
      <p className="text-muted-foreground">{t('nodeReleaseOperation.progressValue', { percent: percent.format(progress / 100) })}</p>
    </>}
  </>
}

function NodeOperationDetails({ operation }: { operation: NodeReleaseOperation }) {
  const { t, i18n } = useTranslation()
  const { phase, image, previous_image, updated_at } = operation
  const generation = operation.generation.toLocaleString(i18n.resolvedLanguage)
  return <>
    {updated_at && <time dateTime={updated_at} className="block text-muted-foreground">{new Date(updated_at).toLocaleString(i18n.resolvedLanguage)}</time>}
    <details className="text-muted-foreground"><summary className="cursor-pointer">{t('nodeReleaseOperation.details')}</summary>
      <div className="mt-1 space-y-1">
        <p>{t('nodeReleaseOperation.phase', { phase: phase || '—' })} · {t('nodeReleaseOperation.generation', { generation })}</p>
        {image && <p className="break-all font-mono">{t('nodeReleaseOperation.targetImage', { image })}</p>}
        {previous_image && <p className="break-all font-mono">{t('nodeReleaseOperation.previousImage', { image: previous_image })}</p>}
      </div>
    </details>
  </>
}

export function NodeReleaseStatus({ operation }: { operation?: NodeReleaseOperation }) {
  const { t } = useTranslation()
  if (!operation) return <p className="text-xs text-muted-foreground">{t('nodeReleaseOperation.notLoaded')}</p>
  if (operation.status === 'idle') return <p className="text-xs text-muted-foreground">{t('nodeReleaseOperation.idle')}</p>
  return <div className="space-y-2 rounded-md border p-3 text-xs" aria-live="polite">
    <NodeOperationHeader status={operation.status} action={operation.action} />
    <NodeOperationProgress operation={operation} />
    <NodeOperationDetails operation={operation} />
    {operation.error_code && <p role="alert" className="text-destructive">{t('nodeReleaseOperation.errorCode', { code: operation.error_code })}</p>}
  </div>
}
