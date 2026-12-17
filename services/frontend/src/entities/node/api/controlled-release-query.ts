import { useQuery } from '@tanstack/react-query'
import { compareVersions } from '../lib/compare-versions'

export function useReleaseQuery<T>(key: string, load: () => Promise<T>, ttl: number) {
  return useQuery({
    queryKey: [key],
    queryFn: load,
    staleTime: ttl,
    gcTime: ttl * 2,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    refetchInterval: ttl,
    retry: 1,
  })
}

export function releaseIsNewer(current: string | null, latest: string | null | undefined) {
  if (!current || !latest) return false
  // Existing release sources normalize their leading v before comparison.
  const currentVersion = current.trim().replace(/^v/i, '')
  const latestVersion = latest.trim().replace(/^v/i, '')
  return compareVersions(currentVersion, latestVersion) < 0
}

export function publicReleaseResponse(url: string, accept: string) {
  return fetch(url, {
    referrerPolicy: 'no-referrer',
    credentials: 'omit',
    headers: { Accept: accept },
  })
}
