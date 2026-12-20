import type { Stage } from './core-progress'

export function failureNotice(error: unknown, stage?: Stage) {
  const response = error as { status?: number; data?: { detail?: { code?: string } } } | undefined
  const code = response?.data?.detail?.code
  const message = error instanceof Error ? error.message : ''
  if (message === 'restored') return 'coreChange.restored'
  if (message === 'recovery_failed') return 'coreChange.recoveryFailed'
  if (stage === 'configuring') return 'coreChange.configFailed'
  if (message.startsWith('Preparation ')) return 'coreChange.prepareFailed'
  const conflict = preflightError(code, message)
  if (conflict) return conflict
  if (response?.status === 403) return 'nodes.details.noAccess'
  if (stage === 'preparing' || stage === 'staging') return 'coreChange.prepareFailed'
  if (stage === 'stopping') return 'coreChange.stopFailed'
  if (response?.status && response.status < 500) return 'coreChange.rejected'
  return 'coreChange.failed'
}

function preflightError(code: string | undefined, message: string) {
  if (code === 'catalog_unavailable') return 'coreChange.catalogOffline'
  if (code === 'rollback_unavailable') return 'coreChange.rollbackUnavailable'
  if (code === 'node_not_ready') return 'serverInfo.incompatible'
  if (code === 'catalog_changed' || code === 'release_unavailable' || message === 'Image changed') return 'coreChange.releaseChanged'
  if (code === 'configuration_changed' || code === 'stale_generation' || message === 'Core changed' || message === 'Stale generation') return 'serverCore.changed'
  if (code === 'prepare_unsupported') return 'runtime.updateNode'
}
