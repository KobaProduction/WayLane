import { useQuery } from '@tanstack/react-query'
import { $fetch } from '@/shared/api/http'
import { isXrayImage, officialCoreCatalog, type OfficialCoreCatalog, type OfficialCoreRelease } from './core-release-contract'
import { parseReleaseCatalog, releaseCommand, type ReleaseCatalog } from '../model/blaze-release-catalog'
import { imageNotice, type InstallImage } from '../model/install-selection'

type CoreEngine = 'xray' | 'blazecore'
export const releaseKeys = {
  all: ['install-images'] as const,
  node: (uuid: string) => [...releaseKeys.all, uuid] as const,
  catalog: (uuid: string, engine: string) => [...releaseKeys.node(uuid), engine] as const,
}

export async function fetchCoreVersionCatalog(nodePath: string, engine: CoreEngine, signal: AbortSignal) {
  const path = nodePath + '/core-releases'
  const value = officialCoreCatalog(await $fetch<unknown>(path, { query: { engine }, signal, retry: 0, timeout: engine === 'blazecore' ? 45_000 : 15_000 }))
  if (!value || (engine === 'xray' && !value.releases.every(isXrayImage))) throw new Error('Unrecognized core version catalog')
  return value
}

export function selectableOfficialRelease(catalog: OfficialCoreCatalog, row: OfficialCoreRelease) {
  return catalog.status !== 'unavailable' && catalog.channels[row.channel] === 'listed' && row.status === 'preparable'
}

async function readBlazeCatalog(base: string, signal: AbortSignal): Promise<ReleaseCatalog> {
  const snapshot = parseReleaseCatalog(await $fetch<unknown>(base + '/releases', { signal, retry: 0, timeout: 45_000 }))
  if (!snapshot) throw new Error('Invalid BlazeCore release catalog')
  return snapshot
}

export async function readImages(uuid: string, engine: CoreEngine, signal: AbortSignal): Promise<InstallImage[]> {
  const base = '/api/node-registry/nodes/' + encodeURIComponent(uuid)
  if (engine === 'xray') {
    const catalog = await fetchCoreVersionCatalog(base, engine, signal)
    if (catalog.status === 'unavailable') throw new Error('Xray catalog unavailable')
    return catalog.releases.map(row => ({
      id: row.id, tag: row.tag, channel: row.channel, notice: imageNotice(row), blocked: !selectableOfficialRelease(catalog, row),
      choice: { catalog_revision: catalog.catalog_revision, release_id: row.id, expected_digest: undefined },
    }))
  }
  const catalog = await readBlazeCatalog(base + '/blazecore', signal)
  if (catalog.status === 'unavailable') throw new Error('BlazeCore catalog unavailable')
  return catalog.releases.map(row => {
    const release = releaseCommand(catalog, row.id, 0)?.release
    const requiresStop = row.status === 'needs_stop' && !!row.image && !!row.source_sha
    return { id: row.id, tag: row.tag, channel: row.channel, notice: imageNotice(row), requiresStop, blocked: !release && !requiresStop,
      choice: { catalog_revision: catalog.catalog_revision, release_id: row.id, expected_digest: release?.expected_digest ?? row.image?.split('@')[1] } }
  })
}

export function useInstallImages(uuid: string, engine: CoreEngine, privatePull: boolean, generation: number) {
  return useQuery<InstallImage[]>({
    queryKey: [...releaseKeys.catalog(uuid, engine), privatePull, generation], retry: false, refetchOnWindowFocus: false,
    staleTime: 5 * 60_000,
    queryFn: ({ signal }) => readImages(uuid, engine, signal),
  })
}
