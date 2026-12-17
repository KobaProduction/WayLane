export type Preset = {
  id: string
  name: string
  certificate_pem: string
  fingerprint_sha256: string
  subject: string
  not_after: string
  revision: number
}
export type Target = { node_uuid: string; node_name: string; core_id: number | null; inbound_tag: string; generation: number; runtime_status: string }
export type Binding = { node_uuid: string; preset_id: string; preset_name: string; revision: number; inbound_tag: string }
export type ApplyResult = { node_uuid: string; status: string }
