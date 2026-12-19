import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'

declare global {
  interface Window {
    resetLoadingBarInitialState?: () => void
  }
}

const IMMEDIATE_ROUTES = [/^\/settings\/(general|cleanup|theme)$/, /^\/nodes\/(cores|logs)$/, /^\/core-configurations$/]

export const shouldCompleteRouteProgress = (pathname: string) => IMMEDIATE_ROUTES.some(pattern => pattern.test(pathname))
export const advanceRouteProgress = (current: number) => current >= 90 ? current : Math.min(current + Math.max(2, (90 - current) * 0.18), 90)

class ProgressTimers {
  private completion: ReturnType<typeof setTimeout> | undefined
  private interval: ReturnType<typeof setInterval> | undefined

  constructor(private readonly setProgress: (next: number | ((current: number) => number)) => void) {}

  clear() {
    clearTimeout(this.completion)
    clearInterval(this.interval)
    this.completion = undefined
    this.interval = undefined
  }

  complete() {
    this.clear()
    this.setProgress(100)
  }

  start() {
    this.clear()
    this.setProgress(20)
    this.interval = setInterval(() => this.setProgress(advanceRouteProgress), 180)
    this.completion = setTimeout(() => this.complete(), 800)
  }
}

function followRouteProgress(pathname: string, search: string, previous: RefObject<string>, timers: ProgressTimers) {
  const current = pathname + search
  if (previous.current && current !== previous.current) window.resetLoadingBarInitialState?.()
  previous.current = current
  if (shouldCompleteRouteProgress(pathname)) timers.complete()
  else timers.start()
  return () => timers.clear()
}

export function useRouteProgress(pathname: string, search: string) {
  const [progress, setProgress] = useState(0)
  const previous = useRef('')
  const timers = useMemo(() => new ProgressTimers(setProgress), [setProgress])
  useEffect(() => followRouteProgress(pathname, search, previous, timers), [pathname, search, timers])
  const finish = useCallback(() => setProgress(0), [])
  return { progress, finish }
}
