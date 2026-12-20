export interface TlsCertificateDraft {
  mode: 'path' | 'content' | 'preset'
  presetId?: string
  certificateFile: string
  keyFile: string
  certificate: string
  key: string
  ocspStapling: string
  /** WayLane / Xray: cert material stays on the node; control plane skips loading for SNI. */
  serveOnNode: boolean
}

function textFromCertificateContent(value: unknown): string {
  if (Array.isArray(value)) return value.map(part => String(part)).join('\n')
  return typeof value === 'string' ? value : ''
}

function readCertificateDraft(item: Record<string, unknown>): TlsCertificateDraft {
  const certificate = textFromCertificateContent(item.certificate)
  const key = textFromCertificateContent(item.key)
  const hasContent = ['certificate', 'key'].some(name => Object.prototype.hasOwnProperty.call(item, name))
  return {
    mode: typeof item.waylaneTlsPresetId === 'string' ? 'preset' : hasContent || certificate || key ? 'content' : 'path',
    ...(typeof item.waylaneTlsPresetId === 'string' ? { presetId: item.waylaneTlsPresetId } : {}),
    certificateFile: typeof item.certificateFile === 'string' ? item.certificateFile : '',
    keyFile: typeof item.keyFile === 'string' ? item.keyFile : '',
    certificate,
    key,
    ocspStapling: item.ocspStapling == null ? '' : String(item.ocspStapling),
    serveOnNode: item.serveOnNode === true,
  }
}

export function readTlsCertificateDrafts(value: unknown): TlsCertificateDraft[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object')).map(readCertificateDraft)
}

function pemContentLines(text: string): string[] {
  return text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

function encodeCertificateDraft(item: TlsCertificateDraft) {
  if (item.mode === 'preset') return { waylaneTlsPresetId: item.presetId }
  const ocsp = item.ocspStapling.trim()
  const seconds = ocsp === '' ? undefined : Number(ocsp)
  const base = {
    ...(seconds !== undefined && Number.isFinite(seconds) ? { ocspStapling: seconds } : {}),
    serveOnNode: item.serveOnNode,
  }
  if (item.mode === 'content') {
    return { ...base, certificate: pemContentLines(item.certificate), key: pemContentLines(item.key) }
  }
  return { ...base, certificateFile: item.certificateFile.trim(), keyFile: item.keyFile.trim() }
}

/** Clear the optional field when the last row is removed; unrelated TLS keys stay intact. */
export function writeTlsCertificateDrafts(security: Record<string, unknown>, drafts: readonly TlsCertificateDraft[]): Record<string, unknown> {
  const next = { ...security }
  if (drafts.length === 0) delete next.certificates
  else next.certificates = drafts.map(encodeCertificateDraft)
  return next
}
