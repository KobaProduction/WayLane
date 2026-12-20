export type Preset = {
  id: string
  name: string
  certificate_pem: string
  fingerprint_sha256: string
  subject: string
  not_after: string
  revision: number
}
