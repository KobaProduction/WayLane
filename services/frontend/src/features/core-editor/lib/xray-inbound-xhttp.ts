export function normalizeTransportMetaKey(key: string): string {
  return String(key)
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase()
}

export function getTransportMetaValue(transport: Record<string, unknown> | null, normalizedKey: string): unknown {
  if (!transport) return undefined
  for (const [k, v] of Object.entries(transport)) {
    if (normalizeTransportMetaKey(k) === normalizedKey) return v
  }
  return undefined
}

/** Fill an empty or zero-range padding field only when obfuscation is enabled. */
export function xhttpDefaultPaddingBytes(extra: Record<string, unknown> | null): string | undefined {
  const configured = getTransportMetaValue(extra, 'xpaddingbytes')
  const text = configured === undefined ? '' : String(configured).trim()
  return text === '' || text === '0-0' ? '100-1000' : undefined
}

export function getXhttpExtraRecord(transport: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!transport) return null
  const extra = transport.extra
  if (extra === undefined || extra === null) return null
  if (typeof extra !== 'object' || Array.isArray(extra)) return null
  return extra as Record<string, unknown>
}

const XHTTP_META_FALLBACK_BY_KEY: Readonly<Record<string, string>> = {
  headers: 'headers',
  xpaddingobfsmode: 'xPaddingObfsMode',
  xpaddingbytes: 'xPaddingBytes',
  xpaddingkey: 'xPaddingKey',
  xpaddingheader: 'xPaddingHeader',
  xpaddingplacement: 'xPaddingPlacement',
  xpaddingmethod: 'xPaddingMethod',
  uplinkhttpmethod: 'uplinkHTTPMethod',
  sessionplacement: 'sessionPlacement',
  sessionkey: 'sessionKey',
  sessionidplacement: 'sessionIDPlacement',
  sessionidkey: 'sessionIDKey',
  sessionidtable: 'sessionIDTable',
  sessionidlength: 'sessionIDLength',
  seqplacement: 'seqPlacement',
  seqkey: 'seqKey',
  uplinkdataplacement: 'uplinkDataPlacement',
  uplinkdatakey: 'uplinkDataKey',
  uplinkchunksize: 'uplinkChunkSize',
  scmaxeachpostbytes: 'scMaxEachPostBytes',
  scminpostsintervalms: 'scMinPostsIntervalMs',
  scmaxbufferedposts: 'scMaxBufferedPosts',
  scstreamupserversecs: 'scStreamUpServerSecs',
  servermaxheaderbytes: 'serverMaxHeaderBytes',
  nogrpcheader: 'noGRPCHeader',
  nosseheader: 'noSSEHeader',
  xmux: 'xmux',
  downloadsettings: 'downloadSettings',
}

export function resolveTransportMetaKey(transport: Record<string, unknown> | null, normalizedKey: string, fallback: string): string {
  if (!transport) return fallback
  for (const k of Object.keys(transport)) {
    if (normalizeTransportMetaKey(k) === normalizedKey) return k
  }
  return fallback
}

function isXhttpExtraMetaKey(normalizedKey: string): boolean {
  return Object.prototype.hasOwnProperty.call(XHTTP_META_FALLBACK_BY_KEY, normalizedKey)
}

/** Project a generic form field using the same metadata ownership as draft writes. */
export function readInboundTransportField(transport: Record<string, unknown> | null, type: string, key: string): unknown {
  const normalized = normalizeTransportMetaKey(key)
  return type === 'xhttp' && isXhttpExtraMetaKey(normalized)
    ? getTransportMetaValue(getXhttpExtraRecord(transport), normalized)
    : transport?.[key]
}

function xhttpExtraForPatch(transport: Record<string, unknown>, patch: Record<string, unknown>, explicit: boolean): Record<string, unknown> {
  // An edit may start from the same object as the saved profile and undo snapshot.
  if (!explicit) return { ...getXhttpExtraRecord(transport) }
  const extra = patch.extra
  return extra && typeof extra === 'object' && !Array.isArray(extra) ? { ...extra } : {}
}

function patchXhttpMeta(extra: Record<string, unknown>, normalized: string, key: string, value: unknown): void {
  const field = resolveTransportMetaKey(extra, normalized, key)
  const empty = typeof value === 'string' && value.trim() === ''
  if (empty || value === undefined) delete extra[field]
  else extra[field] = value
}

/** XHTTP metadata lives under extra; explicit extra patches can also clean legacy root keys. */
export function patchInboundXhttpTransport(current: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const record = { ...current }
  const explicit = Object.prototype.hasOwnProperty.call(patch, 'extra')
  const extra = xhttpExtraForPatch(record, patch, explicit)
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'extra') continue
    const normalized = normalizeTransportMetaKey(key)
    if (isXhttpExtraMetaKey(normalized)) {
      if (!(explicit && value === undefined)) patchXhttpMeta(extra, normalized, key, value)
      delete record[key]
      continue
    }
    if (value === undefined) delete record[key]
    else record[key] = value
  }
  if (Object.keys(extra).length === 0) delete record.extra
  else record.extra = extra
  return record
}

function collectXhttpMetadataMoves(transport: Record<string, unknown>): [string, string, string][] {
  return Object.entries(XHTTP_META_FALLBACK_BY_KEY).flatMap<[string, string, string]>(([normalizedKey, fallbackKey]) => {
    const rootKey = resolveTransportMetaKey(transport, normalizedKey, fallbackKey)
    return rootKey !== 'extra' && Object.prototype.hasOwnProperty.call(transport, rootKey)
      ? [[normalizedKey, fallbackKey, rootKey]]
      : []
  })
}

export function migrateInboundXhttpRootMetadata(root: Record<string, unknown>, extra: Record<string, unknown> | null): Record<string, unknown> | null {
  const moves = collectXhttpMetadataMoves(root)
  if (moves.length === 0) return null
  const nextExtra = { ...extra }
  for (const [normalizedKey, fallbackKey, rootKey] of moves) {
    const rootValue = root[rootKey]
    if (getTransportMetaValue(extra, normalizedKey) === undefined && rootValue !== undefined) {
      nextExtra[resolveTransportMetaKey(extra, normalizedKey, fallbackKey)] = rootValue
    }
  }
  const patch: Record<string, unknown> = { extra: Object.keys(nextExtra).length > 0 ? nextExtra : undefined }
  for (const [, , rootKey] of moves) patch[rootKey] = undefined
  return patch
}

export function buildXhttpMetadataPatch(
  inboundTransport: Record<string, unknown> | null,
  xhttpExtra: Record<string, unknown> | null,
  updates: Record<string, unknown>,
): Record<string, unknown> {
  const extra = { ...xhttpExtra }
  for (const [key, value] of Object.entries(updates)) {
    const resolved = resolveTransportMetaKey(xhttpExtra, key, XHTTP_META_FALLBACK_BY_KEY[key] ?? key)
    if (value === undefined || String(value).trim() === '') delete extra[resolved]
    else extra[resolved] = value
  }
  // Clean up legacy root-level metadata that fails strict schema.
  const patch: Record<string, unknown> = { extra: Object.keys(extra).length > 0 ? extra : undefined }
  for (const [key, fallback] of Object.entries(XHTTP_META_FALLBACK_BY_KEY)) {
    patch[resolveTransportMetaKey(inboundTransport, key, fallback)] = undefined
  }
  return patch
}
