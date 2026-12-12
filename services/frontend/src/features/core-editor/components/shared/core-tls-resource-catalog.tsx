import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { $fetch } from '@/service/http'

/** Safe TLS catalog projection shared by the Xray and BlazeCore editors.
 * Certificate PEM and protected keys are never fetched in this workflow. */
export type CoreTlsResource = {
  id: string
  name: string
  revision: number
  subject?: string
  not_after?: string | null
}

export function useCoreTlsResourceCatalog(enabled = true) {
  const [resources, setResources] = useState<CoreTlsResource[]>([])
  const [loading, setLoading] = useState(enabled)
  const [error, setError] = useState(false)
  const request = useRef(0)

  const refresh = useCallback(async () => {
    if (!enabled) return
    const current = ++request.current
    setLoading(true)
    setError(false)
    try {
      const list = await $fetch<CoreTlsResource[]>('/api/tls-presets/metadata', { retry: 0 })
      if (current === request.current) setResources(list)
    } catch {
      if (current === request.current) {
        setError(true)
        setResources([])
      }
    } finally {
      if (current === request.current) setLoading(false)
    }
  }, [enabled])

  useEffect(() => {
    void refresh()
    return () => { request.current += 1 }
  }, [refresh])

  return { resources, loading, error, refresh }
}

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
