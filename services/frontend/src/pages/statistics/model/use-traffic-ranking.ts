import { getErrorStatus } from '@/shared/lib/error-utils'
import { useEffect, useState } from 'react'
import { readTrafficRanking, type TrafficRanking } from '@/entities/usage-analytics'
import { loadHidden, noExclusions } from './traffic-ranking'

type Result = { query: string; revision: number; data?: TrafficRanking; error?: string }
const storageKey = 'waylane:node-usage-hidden-v1'

export function useHiddenGroups() {
  const [hidden, setHidden] = useState(() => {
    try { return loadHidden(localStorage.getItem(storageKey)) } catch { return noExclusions() }
  })
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(hidden)) } catch { /* Optional local preference. */ }
  }, [hidden])
  return [hidden, setHidden] as const
}

export function rankingError(error: unknown) {
  const status = getErrorStatus(error)
  if (status === 401) return 'Сеанс завершён. Войдите снова, чтобы открыть статистику.'
  if (status === 403) return 'Статистика всех подписок доступна только владельцу панели.'
  if (status === 422) return 'Сервер отклонил параметры. Проверьте период и фильтры.'
  return 'Не удалось получить статистику от сервера. Попробуйте обновить данные.'
}

export function useTrafficRanking(query: string | null, revision: number) {
  const [result, setResult] = useState<Result>()
  useEffect(() => {
    if (!query) return
    const controller = new AbortController()
    readTrafficRanking(query, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ query, revision, data })
    }, error => {
      if (!controller.signal.aborted) setResult({ query, revision, error: rankingError(error) })
    })
    return () => controller.abort()
  }, [query, revision])
  return query && result?.query === query && result.revision === revision ? result : undefined
}
