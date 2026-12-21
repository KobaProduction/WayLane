import { useEffect, useMemo, useState } from 'react'
import { $fetch } from '@/shared/api/http'
import { isDocumentRevisionMismatch } from './revision-conflict'

export type JsonRequest = { url: string; revision: number | null; body?: Record<string, unknown>; onConflict?: (stale: true) => void }
type Result = { revision: number | null; document: Record<string, unknown> }

function requestDocument({ url, body }: JsonRequest, signal: AbortSignal) {
  return $fetch<Result>(url, { method: body ? 'POST' : 'GET', body, retry: 0, signal, cache: 'no-store' })
}

type ResponseState = { request: JsonRequest; data?: Result; stale: boolean }

function useResponse(request: JsonRequest) {
  const [result, setResult] = useState<ResponseState>()
  useEffect(() => {
    if (!request.url) { setResult(undefined); return }
    const controller = new AbortController()
    const { signal } = controller
    requestDocument(request, signal).then(data => {
      if (!signal.aborted) setResult({ request, data, stale: data.revision !== request.revision })
    }).catch(error => {
      if (!signal.aborted) setResult({ request, stale: isDocumentRevisionMismatch(error) })
    })
    return () => controller.abort()
  }, [request])
  return result?.request === request ? result : undefined
}

/** Only keep the active response in component state. Neither drafts nor resolved keys enter the query cache. */
export function useJsonDocument({ url, revision, body, onConflict }: JsonRequest) {
  const [attempt, setAttempt] = useState(0)
  const request = useMemo(() => ({ url, revision, body, attempt }), [url, revision, body, attempt])
  const active = useResponse(request)
  useEffect(() => {
    if (active?.stale) onConflict?.(true)
  }, [active, onConflict])
  return { loading: !active, stale: active?.stale, document: active?.data?.document, retry: () => setAttempt(n => n + 1) }
}
