import { useEffect, useState } from 'react'
import { readSettings, commitSettings, type OutboundSettingsProps } from './outbound-special-setting-support'

export const FREEDOM_DOMAIN_STRATEGIES = ['AsIs', 'UseIP', 'UseIPv6v4', 'UseIPv6', 'UseIPv4v6', 'UseIPv4', 'ForceIP', 'ForceIPv6v4', 'ForceIPv6', 'ForceIPv4v6', 'ForceIPv4'] as const

export type NoiseRow = { type: string; packet: string; delay: string }
export type FinalRuleRow = { action: 'allow' | 'block'; network: string; port: string; ipText: string; blockDelay: string }

function parseNoiseRows(settings: Record<string, unknown>): NoiseRow[] {
  const raw = settings.noises
  if (!Array.isArray(raw) || raw.length === 0) return []
  return raw.map((item): NoiseRow => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { type: 'rand', packet: '', delay: '' }
    const o = item as Record<string, unknown>
    return {
      type: typeof o.type === 'string' ? o.type : 'rand',
      packet: o.packet != null ? String(o.packet) : '',
      delay: o.delay != null ? String(o.delay) : '',
    }
  })
}

function parseFinalRuleRows(settings: Record<string, unknown>): FinalRuleRow[] {
  return Array.isArray(settings.finalRules) ? settings.finalRules.map(parseFinalRuleRow) : []
}

function parseFinalRuleRow(item: unknown): FinalRuleRow {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return { action: 'block', network: '', port: '', ipText: '', blockDelay: '' }
  }
  const row = item as Record<string, unknown>
  const network = Array.isArray(row.network) ? row.network.join(',') : stringValue(row.network)
  return {
    action: row.action === 'allow' ? 'allow' : 'block',
    network,
    port: row.port == null ? '' : String(row.port),
    ipText: Array.isArray(row.ip) ? row.ip.map(String).join('\n') : '',
    blockDelay: row.blockDelay == null ? '' : String(row.blockDelay),
  }
}

function stringValue(value: unknown) {
  return typeof value === 'string' ? value : ''
}

function buildIpArray(ipText: string): string[] | undefined {
  const lines = ipText
    .split(/[\n,]+/)
    .map(s => s.trim())
    .filter(Boolean)
  return lines.length > 0 ? lines : undefined
}


function cleanFragment(out: Record<string, unknown>) {
  const frag = out.fragment
  if (!frag || typeof frag !== 'object' || Array.isArray(frag)) return
  const fields = frag as Record<string, unknown>
  const packets = String(fields.packets ?? '').trim()
  const length = String(fields.length ?? '').trim()
  const interval = String(fields.interval ?? '').trim()
  if (!packets && !length && !interval) delete out.fragment
  else out.fragment = { ...(packets ? { packets } : {}), ...(length ? { length } : {}), ...(interval ? { interval } : {}) }
}

function cleanFreedomArrays(out: Record<string, unknown>) {
  if (Array.isArray(out.noises) && out.noises.length === 0) delete out.noises

  if (Array.isArray(out.finalRules)) {
    const cleaned = (out.finalRules as unknown[]).filter(r => r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r as object).length > 0)
    if (cleaned.length === 0) delete out.finalRules
    else out.finalRules = cleaned
  }
}

function pruneFreedomSettings(settings: Record<string, unknown>) {
  const out = { ...settings }
  cleanFragment(out)
  cleanFreedomArrays(out)
  if (out.redirect !== undefined && String(out.redirect).trim() === '') delete out.redirect

  if (out.userLevel === '' || out.userLevel === undefined || out.userLevel === null) delete out.userLevel
  else if (typeof out.userLevel === 'string' && out.userLevel.trim() === '') delete out.userLevel

  if (out.proxyProtocol === 0 || out.proxyProtocol === '0') delete out.proxyProtocol

  // Keep explicit `domainStrategy` (including `AsIs`); only drop empty / unset values.
  if (out.domainStrategy === '' || out.domainStrategy === undefined || out.domainStrategy === null) {
    delete out.domainStrategy
  }

  return out
}

function noisePayload(row: NoiseRow) {
  const type = row.type.trim() || 'rand'
  const packet = row.packet.trim()
  const delay = row.delay.trim()
  if (!packet && !delay) return null
  return { type, ...(packet ? { packet } : {}), ...(delay ? { delay } : {}) }
}

function finalRulePayload(row: FinalRuleRow) {
  const net = row.network.trim()
  const network = net.includes(',') ? net.split(',').map(part => part.trim()).filter(Boolean) : net
  const port = row.port.trim()
  const blockDelay = row.blockDelay.trim()
  const ip = buildIpArray(row.ipText)
  return {
    action: row.action,
    ...(net ? { network } : {}),
    ...(port ? { port } : {}),
    ...(ip ? { ip } : {}),
    ...(blockDelay ? { blockDelay } : {}),
  }
}

function keepFinalRule({ action, network, port, ip, blockDelay }: ReturnType<typeof finalRulePayload>) {
  return action === 'allow' || !!(network || port || ip?.length || blockDelay)
}

function writeFreedomRows(ob: OutboundSettingsProps['ob'], commit: (next: Record<string, unknown>) => void, noiseRows: NoiseRow[], ruleRows: FinalRuleRow[]) {
  const next = { ...readSettings(ob) }
  const noises = noiseRows.map(noisePayload).filter(Boolean)
  const finalRules = ruleRows.map(finalRulePayload).filter(keepFinalRule)
  if (noises.length) next.noises = noises
  else delete next.noises
  if (finalRules.length) next.finalRules = finalRules
  else delete next.finalRules
  commit(next)
}

function freedomValues(s: Record<string, unknown>) {
  const domainStrategy = (typeof s.domainStrategy === 'string' && s.domainStrategy ? s.domainStrategy : 'AsIs') as (typeof FREEDOM_DOMAIN_STRATEGIES)[number]
  const redirect = typeof s.redirect === 'string' ? s.redirect : ''
  const userLevel = s.userLevel !== undefined && s.userLevel !== null ? String(s.userLevel) : ''
  const proxyProtocol = s.proxyProtocol === 1 || s.proxyProtocol === 2 ? String(s.proxyProtocol) : '0'

  const frag = (s.fragment && typeof s.fragment === 'object' && !Array.isArray(s.fragment) ? s.fragment : {}) as Record<string, unknown>
  const fragPackets = String(frag.packets ?? '')
  const fragLength = String(frag.length ?? '')
  const fragInterval = String(frag.interval ?? '')
  return { domainStrategy, redirect, userLevel, proxyProtocol, fragPackets, fragLength, fragInterval }
}

export function useFreedomFields(props: OutboundSettingsProps) {
  const { ob, patchOutbound } = props
  const s = readSettings(ob)
  const [noiseRows, setNoiseRows] = useState<NoiseRow[]>(() => parseNoiseRows(s))
  const [ruleRows, setRuleRows] = useState<FinalRuleRow[]>(() => parseFinalRuleRows(s))

  useEffect(() => {
    setNoiseRows(parseNoiseRows(readSettings(ob)))
    setRuleRows(parseFinalRuleRows(readSettings(ob)))
  }, [ob])

  const commitFreedom = (next: Record<string, unknown>) => {
    commitSettings(ob, pruneFreedomSettings(next), patchOutbound)
  }
  const syncNoisesAndRules = (nr: NoiseRow[], rr: FinalRuleRow[]) => writeFreedomRows(ob, commitFreedom, nr, rr)
  return { ...freedomValues(s), noiseRows, setNoiseRows, ruleRows, setRuleRows, commitFreedom, syncNoisesAndRules }
}
