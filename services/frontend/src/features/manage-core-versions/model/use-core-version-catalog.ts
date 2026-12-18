import { useCallback, useEffect, useRef, useState } from 'react'
import { $fetch } from '@/shared/api/http'
import { officialCoreCatalog, type OfficialCoreCatalog, type OfficialCoreRelease } from '../api/core-release-contract'
import type { CoreEngine, CoreVersionOption, CoreVersionsStatus } from './core-versions'

type Read = { value: OfficialCoreCatalog | null; status: CoreVersionsStatus }
type Stream = { request: AbortController | null }

export async function fetchCoreVersionCatalog(nodePath: string, engine: CoreEngine, signal: AbortSignal) {
  const path = nodePath + '/core-releases'
  const value = officialCoreCatalog(await $fetch<unknown>(path, { query: { engine }, signal, retry: 0, timeout: 15_000 }))
  if (!value) throw new Error('Unrecognized core version catalog')
  return value
}

async function replaceCatalog(stream: Stream, read: (signal: AbortSignal) => Promise<OfficialCoreCatalog>, accept: (next: Read) => void) {
  stream.request?.abort()
  const controller = new AbortController()
  stream.request = controller
  accept({ value: null, status: 'loading' })
  try {
    const value = await read(controller.signal)
    if (!controller.signal.aborted) accept({ value, status: value.status === 'unavailable' ? 'unavailable' : 'ready' })
  } catch {
    if (!controller.signal.aborted) accept({ value: null, status: 'unavailable' })
  } finally { if (stream.request === controller) stream.request = null }
}

export function useCoreVersionCatalog(nodeUuid: string, engine: CoreEngine) {
  const [catalog, setCatalog] = useState<Read>({ value: null, status: 'loading' })
  const stream = useRef<Stream>({ request: null }).current
  const refresh = useCallback(() => replaceCatalog(stream, signal => fetchCoreVersionCatalog('/api/node-registry/nodes/' + encodeURIComponent(nodeUuid), engine, signal), setCatalog),
    [stream, nodeUuid, engine])
  useEffect(() => {
    void refresh()
    return () => stream.request?.abort()
  }, [stream, refresh])
  return { ...catalog, refresh }
}

export function selectableOfficialRelease(catalog: OfficialCoreCatalog, row: OfficialCoreRelease) {
  return catalog.status !== 'unavailable' && catalog.channels[row.channel] === 'listed' && row.status === 'preparable'
}

export function versionOptions(catalog: OfficialCoreCatalog | null, supports: (row: OfficialCoreRelease) => boolean): CoreVersionOption[] {
  return catalog?.releases.map(row => ({ id: row.id, tag: row.tag, version: row.version, channel: row.channel,
    selectable: selectableOfficialRelease(catalog, row) && supports(row) })) ?? []
}
