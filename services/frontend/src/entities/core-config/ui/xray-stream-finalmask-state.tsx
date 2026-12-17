function pruneQuicParams(q: any): any | undefined {
  if (!q || typeof q !== 'object') return undefined
  const out: any = {}
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '') continue
    if (k === 'udpHop' && typeof v === 'object' && v !== null) {
      const ports = (v as any).ports
      const interval = (v as any).interval
      if (ports || interval) {
        out[k] = { ports, interval }
      }
      continue
    }
    out[k] = v
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function normalizeFragmentSettings(settings: any): any {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return settings
  const out: any = { ...settings }

  if (out.length != null && (!Array.isArray(out.lengths) || out.lengths.length === 0)) {
    out.lengths = [out.length]
  }
  delete out.length

  const legacyDelay = out.delay ?? out.interval
  if (legacyDelay != null && legacyDelay !== '' && (!Array.isArray(out.delays) || out.delays.length === 0)) {
    out.delays = [legacyDelay]
  }
  delete out.delay
  delete out.interval

  return out
}

function normalizeFinalmaskLayers(raw: any): any {
  if (!raw || typeof raw !== 'object') return raw
  const out: any = { ...raw }

  if (Array.isArray(raw.tcp)) {
    out.tcp = raw.tcp.map((layer: any) => {
      if (!layer || typeof layer !== 'object' || layer.type !== 'fragment') return layer
      return { ...layer, settings: normalizeFragmentSettings(layer.settings) }
    })
  }

  return out
}

export function pruneFinalmask(raw: any): any | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const normalized = normalizeFinalmaskLayers(raw)
  const out: any = {}

  if (Array.isArray(normalized.tcp) && normalized.tcp.length > 0) {
    out.tcp = normalized.tcp
  }

  if (Array.isArray(normalized.udp) && normalized.udp.length > 0) {
    out.udp = normalized.udp
  }

  if (normalized.quicParams && typeof normalized.quicParams === 'object') {
    const q = pruneQuicParams(normalized.quicParams)
    if (q) out.quicParams = q
  }

  return Object.keys(out).length > 0 ? out : undefined
}

export function hasFinalmaskContent(value: Record<string, any> | undefined): boolean {
  return Boolean(
    value &&
    ((Array.isArray(value.tcp) && value.tcp.length > 0) ||
      (Array.isArray(value.udp) && value.udp.length > 0) ||
      (value.quicParams && typeof value.quicParams === 'object' && Object.keys(value.quicParams).length > 0)),
  )
}
