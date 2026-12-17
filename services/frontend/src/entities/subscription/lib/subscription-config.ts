export type SubscriptionContentFormat = 'links' | 'links_base64' | 'xray' | 'wireguard' | 'sing_box' | 'clash' | 'clash_meta' | 'outline'

const WIREGUARD_PROTOCOL = 'wireguard://'
const TEXT_FILE_MIME_TYPE = 'text/plain;charset=utf-8'
const WIREGUARD_CONFIG_MIME_TYPE = 'application/octet-stream'

const safeDecodeURIComponent = (value: string) => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const formatCommaSeparatedValue = (value: string) =>
  value
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
    .join(', ')

const sanitizeFileNameSegment = (value: string | null | undefined) => {
  if (!value) return ''

  return safeDecodeURIComponent(value)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^\.+|\.+$/g, '')
    .trim()
}

const getWireGuardEndpointHost = (hostname: string) => {
  if (hostname.includes(':') && !hostname.startsWith('[')) {
    return `[${hostname}]`
  }

  return hostname
}

const removeWireGuardUriParam = (value: string, param: string) => {
  try {
    const parsed = new URL(value)
    parsed.searchParams.delete(param)
    return parsed.toString()
  } catch {
    return value
  }
}

type ParsedWireGuardUri = {
  address: string
  allowedIps: string
  dns: string
  endpoint: string
  hostname: string
  mtu: string
  port: string
  preSharedKey: string
  privateKey: string
  publicKey: string
  remark: string
  reserved: string
  source: string
  keepalive: string
}

function wireGuardLocation(parsed: URL, source: string) {
  const hostname = parsed.hostname
  const port = parsed.port
  const endpointHost = getWireGuardEndpointHost(hostname)
  return {
    hostname, port, endpoint: port ? `${endpointHost}:${port}` : endpointHost,
    remark: safeDecodeURIComponent(parsed.hash.replace(/^#/, '')),
    source: removeWireGuardUriParam(source, 'dns'),
  }
}

function wireGuardFields(parsed: URL) {
  const { searchParams } = parsed
  return {
    address: searchParams.get('address') || '', allowedIps: searchParams.get('allowedips') || '',
    dns: searchParams.get('dns') || '', mtu: searchParams.get('mtu') || '',
    preSharedKey: searchParams.get('presharedkey') || '', publicKey: searchParams.get('publickey') || '',
    privateKey: safeDecodeURIComponent(parsed.username), reserved: searchParams.get('reserved') || '',
    keepalive: searchParams.get('keepalive') || '',
  }
}

const parseWireGuardUri = (value: string): ParsedWireGuardUri | null => {
  if (!isWireGuardConfigUrl(value)) return null
  try {
    const source = value.trim()
    const parsed = new URL(source)
    return { ...wireGuardLocation(parsed, source), ...wireGuardFields(parsed) }
  } catch {
    return null
  }
}

export const resolveSubscriptionQrUrl = (subscribeUrl: string | null | undefined) => {
  if (!subscribeUrl) return ''

  const value = String(subscribeUrl)
  return value.startsWith('/') ? `${window.location.origin}${value}` : value
}

const normalizeSubscriptionPath = (url: string) => {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}${parsed.search}${parsed.hash}`
  } catch {
    return url.replace(/\/+$/, '')
  }
}

export const resolveSubscriptionPublicUrl = (subscribeUrl: string | null | undefined) => resolveSubscriptionQrUrl(subscribeUrl)

export const resolveSubscriptionPanelBaseUrl = (subscribeUrl: string | null | undefined) => {
  if (!subscribeUrl) return ''

  const value = String(subscribeUrl)

  if (value.startsWith('/')) {
    return normalizeSubscriptionPath(`${window.location.origin}${value}`)
  }

  try {
    const parsed = new URL(value, window.location.origin)
    return normalizeSubscriptionPath(`${window.location.origin}${parsed.pathname}${parsed.search}${parsed.hash}`)
  } catch {
    return normalizeSubscriptionPath(value)
  }
}

export const resolveSubscriptionFetchBaseUrl = (subscribeUrl: string | null | undefined) => {
  return resolveSubscriptionPanelBaseUrl(subscribeUrl)
}

export const buildSubscriptionFormatUrl = (subscribeUrl: string | null | undefined, format: string) => {
  const baseUrl = resolveSubscriptionPanelBaseUrl(subscribeUrl)
  return baseUrl ? `${baseUrl}/${format}` : ''
}

const fetchSubscriptionResource = async <T>(url: string, parser: (response: Response) => Promise<T>, timeoutMs = 8000) => {
  if (!url) {
    throw new Error('Subscription URL is empty')
  }

  const controller = new AbortController()
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetch(url, {
      signal: controller.signal,
    })

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`)
    }

    return parser(response)
  } finally {
    window.clearTimeout(timeoutId)
  }
}

export const fetchSubscriptionContentFromUrl = (url: string, timeoutMs = 8000) => fetchSubscriptionResource(url, response => response.text(), timeoutMs)

export const fetchSubscriptionBlobFromUrl = (url: string, timeoutMs = 8000) => fetchSubscriptionResource(url, response => response.blob(), timeoutMs)

export const fetchSubscriptionContent = (subscribeUrl: string, format: SubscriptionContentFormat, timeoutMs = 8000) =>
  fetchSubscriptionContentFromUrl(buildSubscriptionFormatUrl(subscribeUrl, format), timeoutMs)

export const extractNameFromConfigUrl = (url: string): string | null => {
  const trimmedUrl = url.trim()
  const namePattern = /#([^#]*)/
  const match = trimmedUrl.match(namePattern)

  if (match) {
    return safeDecodeURIComponent(match[1])
  }

  if (trimmedUrl.startsWith('vmess://')) {
    const encodedString = trimmedUrl.replace('vmess://', '')

    try {
      const decodedString = atob(encodedString)
      return JSON.parse(decodedString).ps || null
    } catch {
      return null
    }
  }

  return null
}

function vmessAddress(url: string): string | null {
  try {
    const encodedString = url.replace('vmess://', '').split('#')[0]
    return JSON.parse(atob(encodedString)).add || null
  } catch {
    return null
  }
}

export const extractAddressFromConfigUrl = (url: string): string | null => {
  const trimmedUrl = url.trim()
  if (trimmedUrl.startsWith('vmess://')) return vmessAddress(trimmedUrl)
  try {
    return new URL(trimmedUrl).hostname || null
  } catch {
    const protocolPattern = /^[a-z]+:\/\/([^@]+@)?([^:/?#]+)/i
    return trimmedUrl.match(protocolPattern)?.[2] || null
  }
}

export const isWireGuardConfigUrl = (value: string) => value.trim().toLowerCase().startsWith(WIREGUARD_PROTOCOL)

function wireGuardInterfaceLines(parsed: ParsedWireGuardUri): string[] {
  return [
    ...(parsed.remark ? [`# Name = ${parsed.remark}`] : []),
    '[Interface]',
    `PrivateKey = ${parsed.privateKey}`,
    `Address = ${formatCommaSeparatedValue(parsed.address)}`,
    ...(parsed.dns ? [`DNS = ${formatCommaSeparatedValue(parsed.dns)}`] : []),
    ...(parsed.mtu ? [`MTU = ${parsed.mtu}`] : []),
    ...(parsed.reserved ? [`Reserved = ${parsed.reserved}`] : []),
  ]
}

function wireGuardPeerLines(parsed: ParsedWireGuardUri): string[] {
  return [
    '[Peer]',
    `PublicKey = ${parsed.publicKey}`,
    ...(parsed.preSharedKey ? [`PresharedKey = ${parsed.preSharedKey}`] : []),
    ...(parsed.allowedIps ? [`AllowedIPs = ${formatCommaSeparatedValue(parsed.allowedIps)}`] : []),
    `Endpoint = ${parsed.endpoint}`,
    ...(parsed.keepalive ? [`PersistentKeepalive = ${parsed.keepalive}`] : []),
  ]
}

export const convertWireGuardUrlToConfig = (value: string) => {
  const parsed = parseWireGuardUri(value)
  if (!parsed || !parsed.privateKey || !parsed.publicKey || !parsed.address || !parsed.endpoint) return null
  return [...wireGuardInterfaceLines(parsed), '', ...wireGuardPeerLines(parsed), '', `# URI: ${parsed.source}`].join('\n')
}

export const buildWireGuardDownloadFileName = (value: string) => {
  const parsed = parseWireGuardUri(value)

  if (!parsed) {
    return 'wireguard.conf'
  }

  const fileNameParts = [sanitizeFileNameSegment(parsed.remark)].filter(Boolean)

  const fallbackPart = sanitizeFileNameSegment(formatCommaSeparatedValue(parsed.address).replace(/[,:/[\]]+/g, '-')) || 'wireguard'

  return `${fileNameParts.join('_') || fallbackPart}.conf`
}

export const getWireGuardDownloadPayload = (value: string) => {
  if (!isWireGuardConfigUrl(value)) {
    return null
  }

  const content = convertWireGuardUrlToConfig(value)
  if (!content) {
    return null
  }

  return {
    content,
    fileName: buildWireGuardDownloadFileName(value),
    mimeType: WIREGUARD_CONFIG_MIME_TYPE,
  }
}

export const encodeSubscriptionContentToBase64 = (content: string) => {
  const bytes = new TextEncoder().encode(content)
  const chunkSize = 0x8000
  let binary = ''

  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }

  return btoa(binary)
}

const plainCopy = (content: string) => ({ content, downloadFileName: null, isWireGuard: false })

export const prepareSubscriptionContentForCopy = (content: string) => {
  const configLines = content.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  if (configLines.length === 0 || !configLines.every(isWireGuardConfigUrl)) return plainCopy(content)
  const convertedConfigs = configLines.map(convertWireGuardUrlToConfig).filter((value): value is string => Boolean(value))
  if (convertedConfigs.length !== configLines.length) return plainCopy(content)
  return {
    content: convertedConfigs.join('\n\n'),
    downloadFileName: configLines.length === 1 ? buildWireGuardDownloadFileName(configLines[0]) : 'wireguard.conf',
    isWireGuard: true,
  }
}

export const downloadTextFile = (content: string, fileName: string, mimeType = TEXT_FILE_MIME_TYPE) => {
  const blob = new Blob([content], { type: mimeType })
  const downloadUrl = window.URL.createObjectURL(blob)
  const anchor = document.createElement('a')

  anchor.href = downloadUrl
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  window.URL.revokeObjectURL(downloadUrl)
}
