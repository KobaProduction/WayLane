import { useCallback, useEffect, useRef, useState } from 'react'
import { $fetch } from '@/shared/api/http'

/** Safe TLS catalog projection shared by the Xray and BlazeCore editors.
 * Certificate PEM and protected keys are never fetched in this workflow. */
export type CoreTlsResource = {
  id: string
  name: string
  revision: number
  subject?: string
  not_after?: string | null
}

async function refreshTlsMetadata(isCurrent: () => boolean, setters: {
  setResources: (value: CoreTlsResource[]) => void; setError: (value: boolean) => void; setLoading: (value: boolean) => void
}) {
  const { setResources, setError, setLoading } = setters
  try {
    const list = await $fetch<CoreTlsResource[]>('/api/tls-presets/metadata', { retry: 0 })
    if (isCurrent()) setResources(list)
  } catch {
    if (isCurrent()) {
      setError(true)
      setResources([])
    }
  } finally {
    if (isCurrent()) setLoading(false)
  }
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
    await refreshTlsMetadata(() => current === request.current, { setResources, setError, setLoading })
  }, [enabled])

  useEffect(() => {
    void refresh()
    return () => { request.current += 1 }
  }, [refresh])

  return { resources, loading, error, refresh }
}
