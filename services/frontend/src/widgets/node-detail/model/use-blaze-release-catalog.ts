import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { $fetch } from '@/shared/api/http'
import { parseReleaseCatalog, type ReleaseCatalog } from './blaze-release-catalog'

type CatalogLoad = { value: ReleaseCatalog | null; reading: boolean; failed: boolean }

async function readCatalog(base: string, signal: AbortSignal): Promise<ReleaseCatalog> {
  const snapshot = parseReleaseCatalog(await $fetch<unknown>(base + '/releases', { signal, retry: 0, timeout: 15000 }))
  if (!snapshot) throw new Error('Invalid BlazeCore release catalog')
  return snapshot
}

async function receiveCatalog(base: string, signal: AbortSignal, setLoad: Dispatch<SetStateAction<CatalogLoad>>) {
  try {
    const value = await readCatalog(base, signal)
    if (!signal.aborted) setLoad({ value, reading: false, failed: false })
  } catch {
    if (!signal.aborted) setLoad(old => ({ ...old, reading: false, failed: true }))
  }
}

export function useBlazeReleaseCatalog(base: string, generation: number | undefined, runtimeStatus: string | undefined) {
  const [load, setLoad] = useState<CatalogLoad>({ value: null, reading: true, failed: false })
  const request = useRef<AbortController | null>(null)
  const refresh = useCallback(async () => {
    request.current?.abort()
    const current = new AbortController()
    request.current = current
    setLoad(old => ({ ...old, reading: true, failed: false }))
    await receiveCatalog(base, current.signal, setLoad)
  }, [base])
  useEffect(() => {
    void refresh()
    return () => request.current?.abort()
  }, [refresh, generation, runtimeStatus])
  return { ...load, refresh }
}
