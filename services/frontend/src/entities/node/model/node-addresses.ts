import type { NodeRegistration } from './node-registry-types'

export function nodeAddresses(node: NodeRegistration) {
  const external = [node.reported_ipv4, node.reported_ipv6].filter((ip): ip is string => !!ip)
  const internal = Array.from(new Set(node.machine_metrics?.internal_ips ?? []))
  return { external, internal }
}

export function releaseLabel(value?: string | null) {
  return value && /^v?\d+\.\d+(?:\.\d+)?(?:[.-][\da-zA-Z]+)*$/.test(value) ? value : null
}
