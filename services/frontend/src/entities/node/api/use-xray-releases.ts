import { readBestEffortLocalJson, writeBestEffortLocalJson } from '@/shared/lib/browser-json-storage'
import { publicReleaseResponse, releaseIsNewer, useReleaseQuery } from './controlled-release-query'

interface Release {
  version: string
  url: string
  isPrerelease?: boolean
}

interface CachedReleases {
  releases: Release[]
  timestamp: number
}

interface XrayReleaseResult {
  latestVersion: string | null
  releaseUrl: string | null
  versions: Release[]
  isLoading: boolean
  hasUpdate: (currentVersion: string | null) => boolean
}

const GITHUB_API_URL = 'https://api.github.com/repos/XTLS/Xray-core/releases?per_page=15'
const CACHE_KEY = 'pg_xray_releases'
const CACHE_DURATION = 10 * 60 * 1000

function setCache(releases: Release[]): void {
  const data: CachedReleases = { releases, timestamp: Date.now() }
  writeBestEffortLocalJson(CACHE_KEY, data)
}

interface XrayGitHubRelease {
  tag_name?: string
  html_url?: string
  draft?: boolean
  prerelease?: boolean
}

function publishedXrayReleases(data: XrayGitHubRelease[]): Release[] {
  return data.filter(release => !release.draft).map(release => ({
    version: release.tag_name?.trim().replace(/^v/i, '') || '',
    url: release.html_url || '',
    isPrerelease: !!release.prerelease,
  })).filter(release => release.version)
}

async function fetchXrayReleases(): Promise<Release[]> {
  const cached = readBestEffortLocalJson(CACHE_KEY) as CachedReleases | null
  if (cached && Date.now() - cached.timestamp < CACHE_DURATION) return cached.releases
  const fallback = cached?.releases || []
  try {
    const response = await publicReleaseResponse(GITHUB_API_URL, 'application/vnd.github.v3+json')
    if (!response.ok) return fallback
    const releases = publishedXrayReleases(await response.json())
    if (releases.length > 0) setCache(releases)
    return releases
  } catch {
    return fallback
  }
}

export function useXrayReleases(): XrayReleaseResult {
  const { data, isLoading } = useReleaseQuery('github-xray-releases', fetchXrayReleases, CACHE_DURATION)
  const releases = data || []
  const latestOfficialRelease = releases.find(r => !r.isPrerelease)
  const latestVersion = latestOfficialRelease?.version || null
  return {
    latestVersion,
    releaseUrl: latestOfficialRelease?.url || null,
    versions: releases,
    isLoading,
    hasUpdate: current => releaseIsNewer(current, latestVersion),
  }
}
