import type { Outbound, Profile } from '@waylane/xray-config-kit'
import { chainLinks, renameChainTarget } from './xray-chains'

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function opaqueReferences(row: Outbound, tag: string) {
  if (row.protocol !== 'unmanaged') return false
  const socket = object(object(row.raw.streamSettings).sockopt)
  return socket.dialerProxy === tag || object(row.raw.proxySettings).tag === tag
}

export function renameBlockers(profile: Profile, index: number, next: string) {
  const tag = profile.outbounds?.[index]?.tag
  if (!tag || tag === next) return []
  if (!next) return removalBlockers(profile, index, new Set([index]))
  const rows = profile.outbounds ?? []
  const blockers = rows.filter(row => opaqueReferences(row, tag)).map(row => row.tag || 'JSON')
  for (const pool of profile.routing?.balancers ?? []) {
    const losesPrefix = pool.selector.some(prefix => tag.startsWith(prefix) && !next.startsWith(prefix) &&
      (prefix !== tag || rows.some((row, i) => i !== index && row.tag?.startsWith(prefix))))
    if (losesPrefix) blockers.push(pool.tag)
  }
  return blockers
}

export function removalBlockers(profile: Profile, index: number, removing: ReadonlySet<number>) {
  const rows = profile.outbounds ?? []
  const tag = rows[index]?.tag
  if (!tag) return []
  const remaining = rows.filter((_, i) => !removing.has(i))
  const sources = chainLinks(remaining).filter(link => link.target === tag).map(link => link.source)
  for (const row of remaining) if (opaqueReferences(row, tag)) sources.push(row.tag || 'JSON')
  profile.routing?.rules.forEach((rule, i) => {
    if (rule.outboundTag === tag) sources.push('routing.rules[' + i + ']')
  })
  for (const pool of profile.routing?.balancers ?? []) {
    if (pool.fallbackTag === tag || pool.selector.some(prefix => tag.startsWith(prefix) &&
      !remaining.some(row => row.tag?.startsWith(prefix)))) sources.push(pool.tag)
  }
  return [...new Set(sources)].map(source => source + ' → ' + tag)
}

export function renameOutboundReferences(profile: Profile, from: string, to: string): Profile {
  const outbounds = profile.outbounds?.map(item => renameChainTarget(item, from, to))
  const { routing } = profile
  if (!routing) return { ...profile, outbounds }
  const rules = routing.rules.map(rule => rule.outboundTag === from ? { ...rule, outboundTag: to } : rule)
  const balancers = routing.balancers?.map(pool => ({
    ...pool,
    ...(pool.fallbackTag === from ? { fallbackTag: to } : {}),
    selector: pool.selector.map(value => value === from && !to.startsWith(from) ? to : value),
  }))
  return { ...profile, outbounds, routing: { ...routing, rules, ...(balancers && { balancers }) } }
}
