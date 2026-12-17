import { useQuery } from '@tanstack/react-query'
import { readBestEffortLocalJson, writeBestEffortLocalJson } from './browser-json-storage'

interface CachedRelease {
  version: string
  url: string
  timestamp: number
}

interface VersionCheckResult {
  hasUpdate: boolean
  latestVersion: string | null
  currentVersion: string | null
  releaseUrl: string | null
  isLoading: boolean
}

interface UseVersionCheckOptions {
  enabled?: boolean
}

const WAYLANE_RELEASE_API_URL = 'https://api.github.com/repos/KobaProduction/waylane/releases?per_page=100'
const CACHE_KEY = 'waylane_monorepo_backend_release'
const CACHE_DURATION = 10 * 60 * 1000

function compareVersions(current: string, latest: string): number {
  const currentParts = current.replace(/^v/, '').split('.').map(Number)
  const latestParts = latest.replace(/^v/, '').split('.').map(Number)

  for (let i = 0; i < Math.max(currentParts.length, latestParts.length); i++) {
    const curr = currentParts[i] || 0
    const lat = latestParts[i] || 0
    if (curr < lat) return -1
    if (curr > lat) return 1
  }
  return 0
}

type Release = { version: string; url: string }
type ReleaseItem = { tag_name?: string; html_url?: string; draft?: boolean; prerelease?: boolean }

function asRelease(cached: CachedRelease | null): Release | null {
  return cached ? { version: cached.version, url: cached.url } : null
}

function selectBackendRelease(releases: unknown): Release | null {
  if (!Array.isArray(releases)) return null

  // Monorepo releases belong to one component; compare only backend releases.
  const release = releases.find((item: ReleaseItem) =>
    !item.draft && !item.prerelease && item.tag_name?.startsWith('backend-v'),
  )
  const version = release?.tag_name?.slice('backend-v'.length) || ''
  const url = release?.html_url || ''
  return { version, url }
}

async function fetchLatestRelease(): Promise<Release | null> {
  const cached = readBestEffortLocalJson(CACHE_KEY) as CachedRelease | null
  if (cached && Date.now() - cached.timestamp < CACHE_DURATION) return asRelease(cached)

  try {
    const response = await fetch(WAYLANE_RELEASE_API_URL, {
      referrerPolicy: 'no-referrer',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) return asRelease(cached)
    const release = selectBackendRelease(await response.json())
    if (!release) return asRelease(cached)
    if (release.version) {
      writeBestEffortLocalJson(CACHE_KEY, { version: release.version, url: release.url, timestamp: Date.now() })
    }
    return release
  } catch {
    return asRelease(cached)
  }
}

function useBackendRelease(enabled: boolean) {
  return useQuery({
    queryKey: ['waylane-release-check'],
    queryFn: fetchLatestRelease,
    enabled,
    staleTime: CACHE_DURATION,
    gcTime: CACHE_DURATION * 2,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    refetchInterval: CACHE_DURATION,
    retry: 1,
  })
}

export function useVersionCheck(currentVersion: string | null, options: UseVersionCheckOptions = {}): VersionCheckResult {
  const enabled = options.enabled ?? true
  const { data, isLoading } = useBackendRelease(enabled)
  const latestVersion = data?.version || null
  const cleanCurrentVersion = currentVersion?.replace(/^v/, '') || null
  const hasUpdate = enabled && !!(cleanCurrentVersion && latestVersion && compareVersions(cleanCurrentVersion, latestVersion) < 0)

  return {
    hasUpdate,
    latestVersion: enabled ? latestVersion : null,
    currentVersion: cleanCurrentVersion,
    releaseUrl: enabled ? data?.url || null : null,
    isLoading: enabled ? isLoading : false,
  }
}
