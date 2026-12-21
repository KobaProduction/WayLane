import type { Outbound } from '@waylane/xray-config-kit'

export type XrayChain = { source: string; target: string; legacy?: boolean }
type Managed = Exclude<Outbound, { protocol: 'unmanaged' }>

function tag(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function managed(item: Outbound): item is Managed {
  return item.protocol !== 'unmanaged' && tag(item.tag)
}

function targets(item: Managed) {
  const links: XrayChain[] = []
  const dialer = item.streamSettings?.sockopt?.dialerProxy
  const proxy = item.proxySettings?.tag
  if (tag(dialer)) links.push({ source: item.tag, target: dialer })
  if (tag(proxy)) links.push({ source: item.tag, target: proxy, legacy: true })
  return links
}

export function chainLinks(outbounds: readonly Outbound[]): XrayChain[] {
  return outbounds.filter(managed).flatMap(targets)
}

export function chainSources(outbounds: readonly Outbound[]) {
  return outbounds.filter(managed).filter(item => !targets(item).length).map(item => item.tag)
}

// An opaque outbound can refer back to the source via raw JSON. Exclude both it
// and any path that reaches it instead of treating it as a terminal hop.
export function chainTargets(outbounds: readonly Outbound[], source: string) {
  const edges = new Map<string, string[]>()
  const blocked = new Set([source])
  for (const item of outbounds) {
    if (!managed(item)) {
      if (tag(item.tag)) blocked.add(item.tag)
      continue
    }
    for (const { target } of targets(item)) {
      const users = edges.get(target) ?? []
      users.push(item.tag)
      edges.set(target, users)
    }
  }
  for (const tag of blocked) for (const user of edges.get(tag) ?? []) blocked.add(user)
  return outbounds.filter(managed).map(item => item.tag).filter(value => !blocked.has(value))
}

function setDialer(outbound: Managed, target?: string): Managed {
  const next = { ...outbound }
  const stream = { ...outbound.streamSettings }
  const socket = { ...stream.sockopt }
  if (target) socket.dialerProxy = target
  else delete socket.dialerProxy
  if (Object.keys(socket).length) stream.sockopt = socket
  else delete stream.sockopt
  if (Object.keys(stream).length) next.streamSettings = stream
  else delete next.streamSettings
  return next
}

function setProxyTag(outbound: Managed, target?: string): Managed {
  const next = { ...outbound }
  if (target) next.proxySettings = { ...outbound.proxySettings, tag: target }
  else delete next.proxySettings
  return next
}

export function changeChain(outbounds: Outbound[], link: XrayChain, remove = false): Outbound[] {
  const { source, target } = link
  const outbound = outbounds.find(item => item.tag === source)
  if (!outbound || !managed(outbound) || !tag(target)) return outbounds
  const links = targets(outbound)
  const legacy = link.legacy ?? (links.length === 1 && !!links[0].legacy)
  const current = links.find(edge => !!edge.legacy === legacy)
  if (legacy && !current) return outbounds
  if (remove ? current?.target !== target : current?.target === target || !chainTargets(outbounds, source).includes(target)) return outbounds
  const update = legacy ? setProxyTag : setDialer
  return outbounds.map(item => item === outbound ? update(outbound, remove ? undefined : target) : item)
}

export function renameChainTarget(item: Outbound, from: string, to: string): Outbound {
  if (!managed(item)) return item
  const updated = item.streamSettings?.sockopt?.dialerProxy === from ? setDialer(item, to) : item
  return item.proxySettings?.tag === from ? setProxyTag(updated, to) : updated
}
