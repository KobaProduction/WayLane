import {
  fetchCoreVersionCatalog, versionOptions, selectableOfficialRelease, type OfficialCoreCatalog, type OfficialCoreRelease,
} from '@/features/manage-core-versions'
import { BLAZE_ARCHIVE_PROVIDER, type ArchiveCatalog, type ArchiveRelease } from './blaze-archive-replacement'

function asPinnedArchive(row: OfficialCoreRelease): ArchiveRelease | null {
  if (row.provider !== BLAZE_ARCHIVE_PROVIDER || !row.source_sha || !row.archive_digest) return null
  return { provider: BLAZE_ARCHIVE_PROVIDER, id: row.id, tag: row.tag, version: row.version, source_sha: row.source_sha,
    published_at: row.published_at, archive_digest: row.archive_digest,
    status: row.status === 'preparable' ? 'preparable' : 'incompatible_node' }
}

function executableArchives(catalog: OfficialCoreCatalog): ArchiveRelease[] {
  return catalog.releases.flatMap(row => {
    const archive = selectableOfficialRelease(catalog, row) ? asPinnedArchive(row) : null
    return archive ? [archive] : []
  })
}

export async function fetchBlazeCoreVersions(base: string, signal: AbortSignal): Promise<ArchiveCatalog> {
  const catalogue = await fetchCoreVersionCatalog(base.slice(0, -'/blazecore'.length), 'blazecore', signal)
  return { catalog_revision: catalogue.catalog_revision, observed_at: catalogue.observed_at,
    status: catalogue.status === 'unavailable' ? 'unavailable' : 'ready', releases: executableArchives(catalogue),
    nightly: catalogue.channels.nightly, officialOptions: versionOptions(catalogue, row => asPinnedArchive(row) !== null) }
}
