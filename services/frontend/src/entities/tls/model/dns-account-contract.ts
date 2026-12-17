export type DNSAccount = {
  id: string
  name: string
  provider: string
  created_at: string
  dns_token_configured: boolean
  zone_token_configured: boolean
  order_count: number
}

export type DNSAccountDraft = {
  name: string
  dnsToken: string
  zoneToken: string
  clearZoneToken: boolean
}

export type DNSAccountPayload = {
  name?: string
  dns_token?: string
  zone_token?: string | null
}

export type DNSAccountVerification = {
  status: 'verified' | 'failed'
  dns_token_active: boolean | null
  zone_read: boolean | null
  message: string
}

export const emptyDNSAccountDraft = (): DNSAccountDraft => ({
  name: '', dnsToken: '', zoneToken: '', clearZoneToken: false,
})

export function dnsAccountPayload(draft: DNSAccountDraft, existing?: DNSAccount): DNSAccountPayload | null {
  const name = draft.name.trim()
  const dns = draft.dnsToken.trim()
  const zone = draft.zoneToken.trim()
  if (!name || name.length > 120 || (!existing && !dns) ||
      [dns, zone].some(token => token && (token.length < 10 || token.length > 2048)) ||
      [draft.name, draft.dnsToken, draft.zoneToken].some(value => /[\r\n\x00]/.test(value)) ||
      (draft.clearZoneToken && zone)) return null

  const result: DNSAccountPayload = {}
  if (!existing || name !== existing.name) result.name = name
  if (dns) result.dns_token = dns
  if (zone) result.zone_token = zone
  else if (existing?.zone_token_configured && draft.clearZoneToken) result.zone_token = null
  return Object.keys(result).length ? result : null
}
