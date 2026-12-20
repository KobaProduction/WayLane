import { useState } from 'react'

export type Links = {
  legacy_active: boolean
  public_uuid: string
  url: string
  generation: number
  link_revision: number
  legacy_url: string | null
  legacy_expires_at: string | null
  legacy_last_used_at: string | null
}

export type LinkAction = 'migrate' | 'bind' | 'remove' | 'replace'
export type LinkChange = { action: LinkAction; expiry?: string; url?: string }

export function localTime(value: string) {
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export function defaultExpiry() {
  return localTime(new Date(Date.now() + 7 * 86400000).toISOString())
}

export function useLegacyDraft(initial: Links) {
  const [input, setInput] = useState(initial.legacy_url ?? '')
  const [expiry, setExpiry] = useState(() => initial.legacy_expires_at ? localTime(initial.legacy_expires_at) : defaultExpiry())
  const url = input.trim()
  const changed = url !== (initial.legacy_url ?? '')
  const dirty = changed || !initial.legacy_expires_at || expiry !== localTime(initial.legacy_expires_at)
  const valid = !!url && url !== initial.url && new Date(expiry).getTime() > Date.now()
  function reset() {
    setInput(initial.legacy_url ?? '')
    setExpiry(initial.legacy_expires_at ? localTime(initial.legacy_expires_at) : defaultExpiry())
  }
  return { input, setInput, expiry, setExpiry, url, changed, canSave: valid && dirty, reset }
}
