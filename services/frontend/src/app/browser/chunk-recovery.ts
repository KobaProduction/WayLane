import { reportChunkLoadFailure } from './browser-diagnostics'
import { lazy, type ComponentType } from 'react'

const CHUNK_RELOAD_KEY = 'waylane:chunk-reload-at'
const CHUNK_RELOAD_WINDOW_MS = 30_000
let reloadPending = false

function getErrorText(error: unknown): string {
  if (typeof error === 'string') {
    return error
  }

  if (error instanceof Error) {
    return `${error.name} ${error.message}`.trim()
  }

  if (typeof error === 'object' && error !== null) {
    const maybeMessage = 'message' in error ? String(error.message) : ''
    const maybeType = 'type' in error ? String(error.type) : ''
    return `${maybeType} ${maybeMessage}`.trim()
  }

  return ''
}

export function isChunkLoadError(error: unknown): boolean {
  const errorText = getErrorText(error)

  return (
    /failed to fetch dynamically imported module/i.test(errorText) ||
    /error loading dynamically imported module/i.test(errorText) ||
    /importing a module script failed/i.test(errorText) ||
    /loading chunk \d+ failed/i.test(errorText) ||
    /chunkloaderror/i.test(errorText)
  )
}

export async function clearBrowserBuildCaches(): Promise<void> {
  const deletions: Promise<unknown>[] = []

  if ('caches' in window) {
    deletions.push(
      window.caches
        .keys()
        .then(keys => Promise.all(keys.map(key => window.caches.delete(key))))
        .catch(() => undefined),
    )
  }

  if ('serviceWorker' in navigator) {
    deletions.push(
      navigator.serviceWorker
        .getRegistrations()
        .then(registrations => Promise.all(registrations.map(registration => registration.unregister())))
        .catch(() => undefined),
    )
  }

  await Promise.all(deletions)
}

function reserveChunkReload(): boolean {
  try {
    const now = Date.now()
    const previous = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0)
    if (now - previous <= CHUNK_RELOAD_WINDOW_MS) return false
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now))
    return true
  } catch {
    // When storage is unavailable, an automatic reload cannot be bounded across pages.
    return false
  }
}

export function recoverFromChunkLoadError(error: unknown): boolean {
  if (!isChunkLoadError(error)) return false
  if (reloadPending) return true
  if (!reserveChunkReload()) return false

  reloadPending = true
  reportChunkLoadFailure()
  void clearBrowserBuildCaches().finally(() => {
    window.location.reload()
  })

  return true
}

export function handleVitePreloadError(event: Event, recover = recoverFromChunkLoadError): void {
  const error = 'payload' in event ? event.payload : (event as CustomEvent<unknown>).detail
  if (recover(error ?? event)) event.preventDefault()
}

export function installChunkLoadRecovery(): void {
  window.addEventListener('vite:preloadError', event => handleVitePreloadError(event))

  window.addEventListener('unhandledrejection', event => {
    if (recoverFromChunkLoadError(event.reason)) {
      event.preventDefault()
    }
  })
}

const pendingReload = <T>() => new Promise<T>(() => undefined)

export function lazyWithChunkRecovery<T extends ComponentType<any>>(importer: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      const module = await importer()
      // A prevented Vite preload error resolves the generated import with undefined.
      if (!module && reloadPending) return pendingReload<{ default: T }>()
      return module
    } catch (error) {
      if (recoverFromChunkLoadError(error)) {
        return pendingReload<{ default: T }>()
      }

      throw error
    }
  })
}
