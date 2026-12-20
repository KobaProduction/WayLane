export type BlazeInstall = {
  action: 'deploy'
  expected_generation: number
  release: { id: string; catalog_revision: string; expected_digest: string }
}


export type ReleaseChannel = 'stable' | 'prerelease' | 'nightly'
export type ReleaseAvailability = 'selectable' | 'incompatible_node' | 'needs_stop' | 'registry_unavailable' | 'unverified'
type CatalogStatus = 'ready' | 'partial' | 'unavailable'
export type OfficialRelease = {
  id: string
  channel: ReleaseChannel
  tag: string
  source_sha: string | null
  version: string
  published_at: string
  image: string | null
  reason?: string | null
  status: ReleaseAvailability
}
export type HistoricalRelease = { id: string; image: string; label: string }
export type ReleaseCatalog = {
  catalog_revision: string
  observed_at: string
  status: CatalogStatus
  releases: OfficialRelease[]
  historical: HistoricalRelease[]
}
export type ReleaseCommand = BlazeInstall

const canonical = /^ghcr\.io\/kobaproduction\/blazecore@(sha256:[0-9a-f]{64})$/
const historyImage = /^ghcr\.io\/(?:arthurkoba|kobaproduction)\/blazecore@sha256:[0-9a-f]{64}$/
const availability = new Set<unknown>(['selectable', 'incompatible_node', 'needs_stop', 'registry_unavailable', 'unverified'])
const catalogStatus = new Set<unknown>(['ready', 'partial', 'unavailable'])

function object(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function label(v: unknown, length = 128): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= length && !/[\u0000-\u001f]/.test(v)
}

function date(v: unknown): v is string {
  return typeof v === 'string' && Number.isFinite(Date.parse(v))
}

function validReleaseProvenance(raw: Record<string, unknown>): boolean {
  const { version, source_sha, image, provider } = raw
  if (!label(version, 32) || !/^\d+\.\d+(?:\.\d+)?(?:-rc\d+)?$/.test(version) || raw.tag !== 'v' + version) return false
  if (provider !== undefined && provider !== 'oci') return false
  if (source_sha !== null && (typeof source_sha !== 'string' || !/^[0-9a-f]{40}$/.test(source_sha))) return false
  return image === null || (typeof image === 'string' && canonical.test(image))
}

function officialRelease(raw: unknown): raw is OfficialRelease {
  if (!object(raw) || !label(raw.id) || !label(raw.tag) || !date(raw.published_at)) return false
  if (raw.channel !== 'stable' && raw.channel !== 'prerelease' && raw.channel !== 'nightly') return false
  if (!availability.has(raw.status) || !validReleaseProvenance(raw)) return false
  return raw.status !== 'selectable' || (raw.image !== null && raw.source_sha !== null)
}

function historicalRelease(raw: unknown): raw is HistoricalRelease {
  return object(raw) && label(raw.id) && label(raw.label, 256)
    && typeof raw.image === 'string' && historyImage.test(raw.image)
}

export function parseReleaseCatalog(raw: unknown): ReleaseCatalog | null {
  if (!object(raw) || !label(raw.catalog_revision) || !date(raw.observed_at) || !catalogStatus.has(raw.status)) return null
  if (!Array.isArray(raw.releases) || !raw.releases.every(officialRelease)) return null
  if (!Array.isArray(raw.historical) || !raw.historical.every(historicalRelease)) return null
  if (new Set(raw.releases.map(row => row.id)).size !== raw.releases.length) return null
  return {
    catalog_revision: raw.catalog_revision, observed_at: raw.observed_at,
    status: raw.status as CatalogStatus, releases: raw.releases, historical: raw.historical,
  }
}

export function releaseCommand(catalog: ReleaseCatalog, id: string, generation: number): ReleaseCommand | null {
  if (catalog.status === 'unavailable' || !Number.isSafeInteger(generation) || generation < 0) return null
  const row = catalog.releases.find(candidate => candidate.id === id)
  const digest = row?.image?.match(canonical)?.[1]
  if (row?.status !== 'selectable' || !digest) return null
  return { action: 'deploy', expected_generation: generation, release: {
    id, catalog_revision: catalog.catalog_revision, expected_digest: digest,
  } }
}

export function exactReleaseConfirmation(expected: ReleaseCommand, current: ReleaseCommand | null): boolean {
  return current !== null && expected.expected_generation === current.expected_generation
    && expected.release.id === current.release.id
    && expected.release.catalog_revision === current.release.catalog_revision
    && expected.release.expected_digest === current.release.expected_digest
}

type RuntimeRead = {
  configured: boolean; generation: number; status?: string
  applied_generation?: number | null; reported_at?: string | null
}
export function releaseMayStart(lifecycle: RuntimeRead | null): boolean {
  if (!lifecycle) return false
  if (!lifecycle.configured) return lifecycle.generation === 0
  return lifecycle.generation > 0 && lifecycle.status === 'stopped' &&
    lifecycle.applied_generation === lifecycle.generation && date(lifecycle.reported_at)
}

export type ConfirmedRuntime = { image: string; version: string | null; generation: number; reportedAt: string }
export function confirmedBlazeRuntime(lifecycle: unknown): ConfirmedRuntime | null {
  if (!object(lifecycle) || lifecycle.configured !== true || lifecycle.status !== 'running') return null
  const { image, generation, applied_generation, reported_at, reported_version } = lifecycle
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation <= 0 || generation !== applied_generation) return null
  if (typeof image !== 'string' || !historyImage.test(image) || !date(reported_at)) return null
  const version = label(reported_version) ? reported_version : null
  if (canonical.test(image) && version === null) return null
  return { image, version, generation, reportedAt: reported_at }
}
