export type AgentTLSBinding = {
  inbound_tag: string
  preset_id: string
  preset_name: string
  revision: number
  fingerprint_sha256: string
  not_after: string
}

export type TLSPresetSummary = {
  id: string
  name: string
  revision: number
  fingerprint_sha256: string
}
