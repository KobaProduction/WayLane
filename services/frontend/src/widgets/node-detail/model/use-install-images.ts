import { useQuery } from '@tanstack/react-query'
import type { StandaloneCoreId } from '@/entities/node'
import { fetchCoreVersionCatalog, selectableOfficialRelease } from '@/features/manage-core-versions'
import { $fetch } from '@/shared/api/http'
import { parseReleaseCatalog, releaseCommand } from './blaze-release-catalog'

async function readImages(uuid: string, engine: StandaloneCoreId, signal: AbortSignal) {
  const base = '/api/node-registry/nodes/' + encodeURIComponent(uuid)
  if (engine === 'xray') {
    const catalog = await fetchCoreVersionCatalog(base, engine, signal)
    return catalog.releases.map(row => ({
      id: row.id, tag: row.tag, channel: row.channel, blocked: !selectableOfficialRelease(catalog, row),
      choice: { catalog_revision: catalog.catalog_revision, release_id: row.id, expected_digest: undefined },
    }))
  }
  const catalog = parseReleaseCatalog(await $fetch<unknown>(base + '/blazecore/releases', { signal, timeout: 30000, retry: 0 }))
  if (!catalog) throw new Error('Invalid image catalog')
  return catalog.releases.map(row => {
    const release = releaseCommand(catalog, row.id, 0)?.release
    return { id: row.id, tag: row.tag, channel: row.channel, blocked: !release,
      choice: { catalog_revision: catalog.catalog_revision, release_id: row.id, expected_digest: release?.expected_digest } }
  })
}

export function useInstallImages(uuid: string, engine: StandaloneCoreId) {
  return useQuery({
    queryKey: ['install-images', uuid, engine], retry: false, refetchOnWindowFocus: false,
    queryFn: ({ signal }) => readImages(uuid, engine, signal),
  })
}
