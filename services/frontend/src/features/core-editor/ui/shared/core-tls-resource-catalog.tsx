import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import type { CoreTlsResource } from '../../model/use-core-tls-resource-catalog'

/** Pure metadata cards. The owning engine adapter decides what selecting
 * a resource means; this view never changes Core or Node configuration. */
export function CoreTlsResourceList({ resources, disabled = false, busy = false,
  actionLabel, actionPendingLabel, expiresLabel, onAction, actionDisabled }: {
  resources: readonly CoreTlsResource[]
  disabled?: boolean
  busy?: boolean
  actionLabel?: string
  actionPendingLabel?: string
  expiresLabel?: string
  onAction?: (resource: CoreTlsResource) => void
  actionDisabled?: (resource: CoreTlsResource) => boolean
}) {
  const { t } = useTranslation()
  const expiry = expiresLabel ?? t('coreEditor.tlsResources.expires')

  return <div className="grid min-w-0 gap-2 sm:grid-cols-2" role="list">
    {resources.map(cert => <div key={cert.id} role="listitem"
      className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm">
      <div className="min-w-0 space-y-1">
        <span className="block break-words font-medium">{cert.name} · v{cert.revision}</span>
        {cert.not_after && <span className="block text-xs text-muted-foreground">
          {expiry}: {new Date(cert.not_after).toLocaleDateString()}
        </span>}
      </div>
      {onAction && <Button type="button" size="sm" variant="outline"
        disabled={disabled || busy || (actionDisabled?.(cert) ?? false)}
        onClick={() => onAction(cert)}>
        {busy ? (actionPendingLabel ?? actionLabel) : actionLabel}
      </Button>}
    </div>)}
  </div>
}
