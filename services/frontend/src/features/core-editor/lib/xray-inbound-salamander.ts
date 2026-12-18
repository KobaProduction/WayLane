import type { Inbound } from '@waylane/xray-config-kit'
import { isPlainRecord } from '@/shared/lib/is-plain-record'

type HysteriaSalamanderFormSettings = { password: string; packetSize: string }

/** Prefer `streamAdvanced.finalmask.udp` (Xray canonical); fall back to legacy `transport.udpmasks`. */
function hysteriaUdpmasksForForm(inbound: Inbound): unknown {
  if (inbound.protocol !== 'hysteria' || inbound.transport.type !== 'hysteria') return undefined
  const finalmaskUdp = (inbound as { streamAdvanced?: { finalmask?: { udp?: unknown } } }).streamAdvanced?.finalmask?.udp
  if (Array.isArray(finalmaskUdp)) return finalmaskUdp
  const transportUdpmasks = (inbound.transport as unknown as { udpmasks?: unknown }).udpmasks
  return Array.isArray(transportUdpmasks) ? transportUdpmasks : undefined
}

export function hysteriaSalamanderSettingsForForm(inbound: Inbound): HysteriaSalamanderFormSettings {
  const empty: HysteriaSalamanderFormSettings = { password: '', packetSize: '' }
  if (inbound.protocol !== 'hysteria' || inbound.transport.type !== 'hysteria') return empty
  const udpmasks = hysteriaUdpmasksForForm(inbound)
  if (!Array.isArray(udpmasks)) return empty
  const salamander = udpmasks.find(mask => isPlainRecord(mask) && mask.type === 'salamander')
  if (!isPlainRecord(salamander) || !isPlainRecord(salamander.settings)) return empty
  const password = salamander.settings.password
  const packetSize = salamander.settings.packetSize
  return {
    password: typeof password === 'string' ? password : '',
    packetSize: packetSize === undefined || packetSize === null ? '' : String(packetSize),
  }
}

/** Write Salamander into `streamSettings.finalmask.udp` per Xray docs; clear legacy `transport.udpmasks`. */
function replaceSalamanderUdpLayers(
  previous: Record<string, unknown>[],
  next: { password?: string; packetSize?: string } | undefined,
): Record<string, unknown>[] {
  const withoutSalamander = previous.filter(mask => mask.type !== 'salamander').map(mask => ({ ...mask }))
  const password = next?.password?.trim() ?? ''
  if (!password) return withoutSalamander
  const settings: Record<string, unknown> = { password }
  const packetSize = next?.packetSize?.trim() ?? ''
  if (packetSize !== '') settings.packetSize = packetSize
  return [...withoutSalamander, { type: 'salamander', settings }]
}

export function applyHysteriaSalamanderToStreamAdvanced(inbound: Inbound, next: { password?: string; packetSize?: string } | undefined): Record<string, unknown> | undefined {
  const streamAdvanced = (inbound as { streamAdvanced?: unknown }).streamAdvanced
  const nextStreamAdvanced = isPlainRecord(streamAdvanced) ? { ...streamAdvanced } : {}
  const finalmask = isPlainRecord(nextStreamAdvanced.finalmask) ? { ...nextStreamAdvanced.finalmask } : {}
  const existingUdp = hysteriaUdpmasksForForm(inbound)
  const currentUdp = Array.isArray(existingUdp) ? existingUdp.filter(isPlainRecord) : []
  const udp = replaceSalamanderUdpLayers(currentUdp, next)
  if (udp.length > 0) finalmask.udp = udp
  else delete finalmask.udp

  if (Object.keys(finalmask).length === 0) delete nextStreamAdvanced.finalmask
  else nextStreamAdvanced.finalmask = finalmask

  return Object.keys(nextStreamAdvanced).length > 0 ? nextStreamAdvanced : undefined
}
