import type { ReleaseChannel as CoreVersionChannel } from '../model/blaze-release-catalog'

type CatalogStatus = 'ready' | 'partial' | 'unavailable'
type ReleaseStatus = 'preparable' | 'incompatible_node' | 'unverified' | 'unavailable'
export type OfficialCoreRelease = {
  id: string; tag: string; version: string; provider: string; channel: CoreVersionChannel
  status: ReleaseStatus; published_at: string; source_sha: string | null; archive_digest?: string | null; reason?: string | null
}
type ChannelStatus = 'listed' | 'not_published' | 'unavailable'
export type OfficialCoreCatalog = {
  catalog_revision: string
  observed_at: string
  status: CatalogStatus
  releases: OfficialCoreRelease[]
  channels: Record<CoreVersionChannel, ChannelStatus>
}

const catalogStatuses = new Set<unknown>(['ready', 'partial', 'unavailable'])
const releaseStatuses = new Set<unknown>(['preparable', 'incompatible_node', 'unverified', 'unavailable'])
const channelStatuses = new Set<unknown>(['listed', 'not_published', 'unavailable'])
const channels = new Set<unknown>(['stable', 'prerelease', 'nightly'])
export const exactReleaseId = /^gh:[1-9][0-9]{0,23}$/
export const opaqueRevision = /^[a-f0-9]{64}$/
export const releaseVersionSyntax = /^v?[0-9]+(?:[.-][A-Za-z0-9]+)+$/

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function stringMatches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && value.length <= 128 && pattern.test(value)
}

export function wireStamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))
}

function releaseProvenance(value: Record<string, unknown>) {
  const { archive_digest, provider, source_sha, status } = value
  if (!stringMatches(provider, /^[a-z][a-z0-9_]{0,63}$/)) return false
  if (source_sha !== null && !stringMatches(source_sha, /^[0-9a-f]{40}$/)) return false
  if (archive_digest != null && !stringMatches(archive_digest, /^sha256:[0-9a-f]{64}$/)) return false
  return status !== 'preparable' || source_sha !== null
}

function releaseRow(value: unknown): value is OfficialCoreRelease {
  if (!isRecord(value) || !stringMatches(value.id, exactReleaseId) || !wireStamp(value.published_at)) return false
  if (!stringMatches(value.tag, releaseVersionSyntax) || !stringMatches(value.version, releaseVersionSyntax)) return false
  return channels.has(value.channel) && releaseStatuses.has(value.status) && releaseProvenance(value)
}

export function isXrayImage(row: OfficialCoreRelease) {
  return row.provider === 'xtls_oci_v1' && row.tag === 'v' + row.version && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?$/.test(row.version)
}

function channelInventory(value: unknown): value is OfficialCoreCatalog['channels'] {
  return isRecord(value) && channelStatuses.has(value.stable) && channelStatuses.has(value.prerelease) && channelStatuses.has(value.nightly)
}

export function officialCoreCatalog(value: unknown): OfficialCoreCatalog | null {
  if (!isRecord(value) || !stringMatches(value.catalog_revision, opaqueRevision) || !wireStamp(value.observed_at)) return null
  if (!catalogStatuses.has(value.status) || !channelInventory(value.channels)) return null
  if (!Array.isArray(value.releases) || !value.releases.every(releaseRow)) return null
  if (new Set(value.releases.map(row => row.id)).size !== value.releases.length) return null
  return { catalog_revision: value.catalog_revision, observed_at: value.observed_at,
    status: value.status as CatalogStatus, channels: value.channels, releases: value.releases }
}
