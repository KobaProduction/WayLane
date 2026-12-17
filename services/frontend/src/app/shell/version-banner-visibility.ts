import { useEffect, useRef, useState, type RefObject } from 'react'
import { readBestEffortLocalJson, writeBestEffortLocalJson } from '@/shared/lib/browser-json-storage'

const STORAGE_KEY = 'version_update_banner_closed'
const COOLDOWN_MS = 24 * 60 * 60 * 1000

interface BannerDismissal {
  timestamp: number
  version: string
}

type BannerPhase = 'hidden' | 'opening' | 'open' | 'closing'
type BannerTimer = RefObject<ReturnType<typeof setTimeout> | undefined>

export function canShowVersionBanner(dismissal: BannerDismissal | null, version: string, now: number) {
  return !dismissal || dismissal.version !== version || now - dismissal.timestamp >= COOLDOWN_MS
}

function readDismissal(): BannerDismissal | null {
  const saved = readBestEffortLocalJson(STORAGE_KEY)
  if (typeof saved !== 'object' || saved === null ||
    !('version' in saved) || typeof saved.version !== 'string' ||
    !('timestamp' in saved) || typeof saved.timestamp !== 'number' || !Number.isFinite(saved.timestamp)) return null
  return { version: saved.version, timestamp: saved.timestamp }
}

function dismissVersion(version: string | null) {
  if (version) writeBestEffortLocalJson(STORAGE_KEY, { timestamp: Date.now(), version })
}

function beginBannerVisibility(version: string | null, phase: (next: BannerPhase) => void, timer: BannerTimer) {
  clearTimeout(timer.current)
  if (!version || !canShowVersionBanner(readDismissal(), version, Date.now())) {
    phase('hidden')
    return
  }

  phase('opening')
  timer.current = setTimeout(() => phase('open'), 100)
  return () => clearTimeout(timer.current)
}

function startBannerDismissal(version: string | null, phase: (next: BannerPhase) => void, timer: BannerTimer) {
  clearTimeout(timer.current)
  phase('closing')
  dismissVersion(version)
  timer.current = setTimeout(() => phase('hidden'), 300)
}

export function useVersionBannerVisibility(version: string | null, currentVersion: string | null) {
  const [phase, setPhase] = useState<BannerPhase>('hidden')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => beginBannerVisibility(version, setPhase, timer), [version, currentVersion])
  return {
    isVisible: phase !== 'hidden',
    isClosing: phase === 'closing',
    isAnimating: phase === 'open',
    dismiss: () => startBannerDismissal(version, setPhase, timer),
  }
}
