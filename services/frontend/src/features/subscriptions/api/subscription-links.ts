import { fetcher } from '@/shared/api/http'
import type { LinkChange, Links } from '../model/link-draft'

const path = (uuid: string) => `/api/subscriptions/${encodeURIComponent(uuid)}/links`

export const getLinks = (uuid: string, signal: AbortSignal) => fetcher<Links>(path(uuid), { signal })

export function updateLinks(uuid: string, initial: Links, { action, expiry, url }: LinkChange) {
  return fetcher<Links>(path(uuid), { method: 'PUT', retry: 0, body: {
    public_uuid: initial.public_uuid,
    generation: initial.generation,
    link_revision: initial.link_revision,
    legacy_url: url || null,
    legacy_expires_at: expiry ? new Date(expiry).toISOString() : null,
    keep_previous: action === 'migrate',
  } })
}
