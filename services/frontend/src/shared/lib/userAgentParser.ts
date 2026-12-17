/**
 * Parse user agent string to extract client information
 */

export interface ClientInfo {
  name: string
  version?: string
  platform?: string
  isKnownClient: boolean
  iconType: 'desktop' | 'mobile' | 'tv' | 'browser' | 'unknown'
}

// First match wins, including v2rayNG before its shorter v2rayN pattern.
const clientPatterns = [
  { pattern: /karing/, name: 'Karing', iconType: 'desktop' as const },
  { pattern: /flclash/, name: 'FlClash', iconType: 'desktop' as const },
  { pattern: /clash[\s.-]?verge|mihomo|clash/, name: 'Clash', iconType: 'desktop' as const },
  { pattern: /v2rayng/, name: 'v2rayNG', iconType: 'mobile' as const },
  { pattern: /v2rayn/, name: 'v2rayN', iconType: 'desktop' as const },
  { pattern: /stash/, name: 'Stash', iconType: 'mobile' as const },
  { pattern: /shadowrocket/, name: 'Shadowrocket', iconType: 'mobile' as const },
  { pattern: /quantumult/, name: 'Quantumult', iconType: 'mobile' as const },
  { pattern: /surge/, name: 'Surge', iconType: 'mobile' as const },
  { pattern: /shadowsocks/, name: 'Shadowsocks', iconType: 'desktop' as const },
  { pattern: /\bsf[aimt]\b|sing[\s-]?box/, name: 'sing-box', iconType: 'desktop' as const },
  { pattern: /hiddify/, name: 'Hiddify', iconType: 'mobile' as const },
  { pattern: /happ/, name: 'Happ', iconType: 'mobile' as const },
  { pattern: /fairvpn/, name: 'FairVPN', iconType: 'mobile' as const },
  { pattern: /v2box/, name: 'V2Box', iconType: 'mobile' as const },
  { pattern: /ktor[\s-]?client/, name: 'Ktor Client', iconType: 'mobile' as const },
  { pattern: /pharos/, name: 'Pharos', iconType: 'mobile' as const },
  { pattern: /napsternetv/, name: 'NapsternetV', iconType: 'mobile' as const },
  { pattern: /oneclick/, name: 'OneClick', iconType: 'mobile' as const },
  { pattern: /streisand/, name: 'Streisand', iconType: 'desktop' as const },
  { pattern: /outline/, name: 'Outline', iconType: 'desktop' as const },
  { pattern: /matsuri/, name: 'Matsuri', iconType: 'mobile' as const },
  { pattern: /sagernet/, name: 'SagerNet', iconType: 'mobile' as const },
  { pattern: /nekobox/, name: 'NekoBox', iconType: 'mobile' as const },
  { pattern: /foxray/, name: 'FoxRay', iconType: 'mobile' as const },
  { pattern: /xraypb/, name: 'XrayPB', iconType: 'mobile' as const },
]

const browserNames = ['Chrome', 'Firefox', 'Safari', 'Edge'] as const
const deviceMatchers = [
  { markers: ['tvos', 'apple tv', 'appletv'], name: 'Apple TV App', platform: 'Apple TV', iconType: 'tv' },
  { markers: ['android tv', 'google tv', 'googletv'], name: 'Android TV App', platform: 'Android TV', iconType: 'tv' },
  { markers: ['android'], name: 'Android App', platform: 'Android', iconType: 'mobile' },
  { markers: ['ios', 'iphone', 'ipad'], name: 'iOS App', platform: 'iOS', iconType: 'mobile' },
] as const

function knownClient(userAgent: string, ua: string): ClientInfo | undefined {
  const client = clientPatterns.find(({ pattern }) => pattern.test(ua))
  if (!client) return undefined

  const versionMatch = userAgent.match(new RegExp(`${client.name.toLowerCase()}[/\\s]([\\d.]+)`, 'i'))
  return {
    name: client.name,
    version: versionMatch?.[1],
    isKnownClient: true,
    iconType: client.iconType,
  }
}

function deviceClient(ua: string): ClientInfo | undefined {
  const device = deviceMatchers.find(({ markers }) => markers.some(marker => ua.includes(marker)))
  if (!device) return undefined

  const { name, platform, iconType } = device
  return { name, platform, iconType, isKnownClient: false }
}

function unknownClient(name = 'Unknown'): ClientInfo {
  return { name, isKnownClient: false, iconType: 'unknown' }
}

export function parseUserAgent(userAgent: string | null | undefined): ClientInfo {
  if (!userAgent) return unknownClient()

  const ua = userAgent.toLowerCase()
  const known = knownClient(userAgent, ua)
  if (known) return known

  // Keep the historic browser order before attempting device detection.
  const browser = browserNames.find(name => ua.includes(name.toLowerCase()))
  if (browser) return { name: browser, isKnownClient: false, iconType: 'browser' }

  const device = deviceClient(ua)
  if (device) return device

  // First alphanumeric word, retaining the original case.
  return unknownClient(userAgent.match(/^([a-zA-Z0-9]+)/i)?.[1])
}

export function formatClientInfo(clientInfo: ClientInfo): string {
  if (!clientInfo.isKnownClient && clientInfo.name === 'Unknown') {
    return 'Unknown client'
  }

  let result = clientInfo.name
  if (clientInfo.version) {
    result += ` ${clientInfo.version}`
  }
  if (clientInfo.platform) {
    result += ` (${clientInfo.platform})`
  }

  return result
}
