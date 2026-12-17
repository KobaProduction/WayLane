import { useIsFetching, useIsMutating } from '@tanstack/react-query'
import { useEffect, useState, useRef, useMemo, useCallback } from 'react'

interface LoadingState {
  isLoading: boolean
  progress: number | undefined
}

let globalLoadingState: LoadingState = {
  isLoading: false,
  progress: undefined,
}

const loadingStateListeners = new Set<(state: LoadingState) => void>()

const notifyListeners = () => {
  loadingStateListeners.forEach(listener => listener(globalLoadingState))
}

export const setGlobalLoading = (isLoading: boolean) => {
  globalLoadingState.isLoading = isLoading
  if (!isLoading) {
    globalLoadingState.progress = undefined
  }
  notifyListeners()
}

export const setGlobalProgress = (progress: number) => {
  globalLoadingState.progress = progress
  notifyListeners()
}

const IGNORED_QUERY_KEYS = [
  'currentAdmin',
  'token',
  'permissions',
  'acl',
  'heartbeat',
  'ping',
  'health',
  'status',
  'online',
  'connection',
  'websocket',
  'realtime',
  'live',
  'stream',
  'sync',
  'background',
  'polling',
  'interval',
  'cron',
  'scheduled',
  'analytics',
  'metrics',
  'telemetry',
  'tracking',
  'monitoring',
  'admin',
  'system',
]

const IGNORED_MUTATION_KEYS = [
  'auth',
  'refresh',
  'permissions',
  'acl',
  'heartbeat',
  'ping',
  'status',
  'online',
  'realtime',
  'live',
  'stream',
  'sync',
  'background',
  'polling',
  'cron',
  'scheduled',
  'analytics',
  'metrics',
  'telemetry',
  'tracking',
  'monitoring',
  'admin',
  'system',
]

const IGNORED_KEY_PATTERNS = (() => {
  const patterns = new Map<string, RegExp>()
  IGNORED_QUERY_KEYS.forEach(key => {
    patterns.set(key, new RegExp(`(^|/)${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|/)`, 'i'))
  })
  return patterns
})()

const IGNORED_MUTATION_PATTERNS = (() => {
  const patterns = new Map<string, RegExp>()
  IGNORED_MUTATION_KEYS.forEach(key => {
    patterns.set(key, new RegExp(`(^|/)${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|/)`, 'i'))
  })
  return patterns
})()

function matchesIgnoredPath(path: string, patterns: Map<string, RegExp>): boolean {
  for (const pattern of patterns.values()) {
    if (pattern.test(path)) return true
  }
  return false
}

function isLoginActivity(path: string): boolean {
  return path.includes('/auth/') || path.includes('/login') || path.includes('/logout')
}

function cachedIgnoredKey(patterns: Map<string, RegExp>, isExcluded: (path: string) => boolean) {
  const identityCache = new WeakMap<object, boolean>()
  const stringCache = new Map<string, boolean>()

  return (key: string[]): boolean => {
    const byIdentity = identityCache.get(key)
    if (byIdentity !== undefined) return byIdentity

    const joined = key.join('/')
    const byString = stringCache.get(joined)
    if (byString !== undefined) {
      identityCache.set(key, byString)
      return byString
    }

    const path = joined.toLowerCase()
    const ignored = matchesIgnoredPath(path, patterns) || isExcluded(path)
    if (stringCache.size > 1000) stringCache.clear()
    stringCache.set(joined, ignored)
    identityCache.set(key, ignored)
    return ignored
  }
}

// Patterns are compiled once, and caching is separate for queries and mutations.
const shouldIgnoreQuery = cachedIgnoredKey(
  IGNORED_KEY_PATTERNS,
  path => path.includes('/api/system/stats') || isLoginActivity(path),
)
const shouldIgnoreMutation = cachedIgnoredKey(IGNORED_MUTATION_PATTERNS, isLoginActivity)

export const LoadingBarConfig = {
  ignoredQueryKeys: IGNORED_QUERY_KEYS,
  ignoredMutationKeys: IGNORED_MUTATION_KEYS,

  addIgnoredQueryKey: (key: string) => {
    if (!IGNORED_QUERY_KEYS.includes(key)) {
      IGNORED_QUERY_KEYS.push(key)
    }
  },

  addIgnoredMutationKey: (key: string) => {
    if (!IGNORED_MUTATION_KEYS.includes(key)) {
      IGNORED_MUTATION_KEYS.push(key)
    }
  },

  removeIgnoredQueryKey: (key: string) => {
    const index = IGNORED_QUERY_KEYS.indexOf(key)
    if (index > -1) {
      IGNORED_QUERY_KEYS.splice(index, 1)
    }
  },

  removeIgnoredMutationKey: (key: string) => {
    const index = IGNORED_MUTATION_KEYS.indexOf(key)
    if (index > -1) {
      IGNORED_MUTATION_KEYS.splice(index, 1)
    }
  },
}

type TimeoutRef = { current: ReturnType<typeof setTimeout> | undefined }
type LoadingTimers = { completion: TimeoutRef; debounce: TimeoutRef; maximum: TimeoutRef }

function useLoadingTimers(): LoadingTimers {
  const completion = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const maximum = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  return { completion, debounce, maximum }
}

function cancelTimer(timer: TimeoutRef) {
  if (timer.current) clearTimeout(timer.current)
}

function clearTimer(timer: TimeoutRef) {
  if (!timer.current) return
  clearTimeout(timer.current)
  timer.current = undefined
}

function startAutomaticBar(timers: LoadingTimers) {
  setGlobalLoading(true)
  clearTimer(timers.completion)
  cancelTimer(timers.maximum)
  timers.maximum.current = setTimeout(() => {
    if (globalLoadingState.isLoading) setGlobalLoading(false)
    timers.maximum.current = undefined
  }, 3000)
}

function finishAutomaticBar(timers: LoadingTimers, isInitialLoad: boolean, setIsInitialLoad: (initial: boolean) => void) {
  clearTimer(timers.maximum)
  const delay = isInitialLoad ? 800 : 100
  timers.completion.current = setTimeout(() => {
    setGlobalLoading(false)
    if (isInitialLoad) setIsInitialLoad(false)
    timers.completion.current = undefined
  }, delay)
}

function useActivityCounts() {
  const queryPredicate = useCallback((query: any) => !shouldIgnoreQuery(query.queryKey), [])
  const mutationPredicate = useCallback((mutation: any) => !shouldIgnoreMutation(mutation.options?.mutationKey || []), [])
  const isFetching = useIsFetching({ predicate: queryPredicate })
  const isMutating = useIsMutating({ predicate: mutationPredicate })
  return { isFetching, isMutating }
}

function useLoadingStateListener(setLoadingState: (state: LoadingState) => void, setIsInitialLoad: (initial: boolean) => void) {
  const resetInitialLoad = useCallback(() => setIsInitialLoad(true), [setIsInitialLoad])
  const listener = useCallback((state: LoadingState) => setLoadingState(state), [setLoadingState])

  useEffect(() => {
    loadingStateListeners.add(listener)
    ;(window as any).resetLoadingBarInitialState = resetInitialLoad

    return () => {
      loadingStateListeners.delete(listener)
    }
  }, [listener, resetInitialLoad])
}

function useAutomaticBar(
  { isFetching, isMutating }: ReturnType<typeof useActivityCounts>,
  timers: LoadingTimers,
  isInitialLoad: boolean,
  setIsInitialLoad: (initial: boolean) => void,
) {
  useEffect(() => {
    const isLoading = isFetching > 0 || isMutating > 0
    cancelTimer(timers.debounce)
    timers.debounce.current = setTimeout(() => {
      if (isLoading && !globalLoadingState.isLoading) startAutomaticBar(timers)
      else if (!isLoading && globalLoadingState.isLoading) finishAutomaticBar(timers, isInitialLoad, setIsInitialLoad)
    }, 16)

    return () => cancelTimer(timers.debounce)
  }, [isFetching, isMutating, isInitialLoad])
}

function useCancelLoadingTimers(timers: LoadingTimers) {
  useEffect(() => {
    return () => {
      cancelTimer(timers.completion)
      cancelTimer(timers.debounce)
      cancelTimer(timers.maximum)
    }
  }, [])
}

function useBarControls({ completion, maximum }: LoadingTimers) {
  const startLoading = useCallback(() => {
    setGlobalLoading(true)
    clearTimer(completion)
  }, [completion])

  const stopLoading = useCallback(() => {
    setGlobalLoading(false)
    clearTimer(maximum)
  }, [maximum])

  const setProgress = useCallback((progress: number) => {
    setGlobalProgress(progress)
  }, [])

  return { startLoading, stopLoading, setProgress }
}

function useBarValue({ isLoading, progress }: LoadingState, controls: ReturnType<typeof useBarControls>) {
  const { startLoading, stopLoading, setProgress } = controls
  return useMemo(
    () => ({ isLoading, progress, startLoading, stopLoading, setProgress }),
    [isLoading, progress, startLoading, stopLoading, setProgress],
  )
}

export const useTopLoadingBar = () => {
  const [loadingState, setLoadingState] = useState<LoadingState>(globalLoadingState)
  const [isInitialLoad, setIsInitialLoad] = useState(true)
  const timers = useLoadingTimers()
  const activity = useActivityCounts()

  useLoadingStateListener(setLoadingState, setIsInitialLoad)
  useAutomaticBar(activity, timers, isInitialLoad, setIsInitialLoad)
  useCancelLoadingTimers(timers)

  const controls = useBarControls(timers)
  return useBarValue(loadingState, controls)
}

export const useLoadingBar = () => {
  const startLoading = () => setGlobalLoading(true)
  const stopLoading = () => setGlobalLoading(false)
  const setProgress = (progress: number) => setGlobalProgress(progress)

  return {
    startLoading,
    stopLoading,
    setProgress,
  }
}
