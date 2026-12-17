import { readBestEffortLocalJson, writeBestEffortLocalJson } from '@/shared/lib/browser-json-storage'
import { publicReleaseResponse, releaseIsNewer, useReleaseQuery } from './controlled-release-query'

interface CachedRelease {
  version: string
  url: string
  timestamp: number
}

interface NodeReleaseResult {
  latestVersion: string | null
  releaseUrl: string | null
  isLoading: boolean
  hasUpdate: (currentVersion: string | null) => boolean
}

const WAYLANE_NODE_RELEASE_API_URL = 'https://api.github.com/repos/KobaProduction/waylane/releases?per_page=100'
const CACHE_KEY = 'waylane_monorepo_node_release'
const CACHE_DURATION = 10 * 60 * 1000

function setCache(version: string, url: string): void {
  const data: CachedRelease = { version, url, timestamp: Date.now() }
  writeBestEffortLocalJson(CACHE_KEY, data)
}

interface GitHubRelease {
  tag_name?: string
  html_url?: string
  draft?: boolean
  prerelease?: boolean
}

function componentNodeRelease(data: unknown) {
  if (!Array.isArray(data)) return null
  const release = data.find((item: GitHubRelease) =>
    !item.draft && !item.prerelease && item.tag_name?.startsWith('node-v'),
  )
  return { version: release?.tag_name?.slice('node-v'.length) || '', url: release?.html_url || '' }
}

async function fetchLatestNodeRelease(): Promise<{ version: string; url: string } | null> {
  const cached = readBestEffortLocalJson(CACHE_KEY) as CachedRelease | null
  const fallback = cached ? { version: cached.version, url: cached.url } : null
  if (cached && Date.now() - cached.timestamp < CACHE_DURATION) return fallback
  try {
    const response = await publicReleaseResponse(WAYLANE_NODE_RELEASE_API_URL, 'application/json')
    if (!response.ok) return fallback

    // A monorepo release belongs to one component.
    const release = componentNodeRelease(await response.json())
    if (!release) return fallback
    if (release.version) setCache(release.version, release.url)
    return release
  } catch {
    return fallback
  }
}

export function useNodeReleases(): NodeReleaseResult {
  const { data, isLoading } = useReleaseQuery('waylane-node-release-check', fetchLatestNodeRelease, CACHE_DURATION)
  return {
    latestVersion: data?.version || null,
    releaseUrl: data?.url || null,
    isLoading,
    hasUpdate: current => releaseIsNewer(current, data?.version),
  }
}
