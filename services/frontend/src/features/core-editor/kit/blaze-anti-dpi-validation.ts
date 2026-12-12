const NAMED_SPLIT_MARKERS = new Set([
  'start', 'middle', 'end', 'sni_extension_data_start',
  'tls_client_hello_start', 'tls_client_hello_end', 'tls_cipher_suites_start',
  'tls_extensions_start', 'http_method_end', 'http_request_target_start',
  'http_request_target_end', 'http_host_header_start',
])

function splitMarkerIdentity(value: string): string | null {
  const match = /^(.+?)(?:([+-])([0-9]+))?$/.exec(value)
  if (!match) return null
  const [, base, sign = '', displacement = '0'] = match
  if (sign && (Number(displacement) < 1 || Number(displacement) > 65535)) return null
  const suffix = sign + (Number(displacement) || '')
  if (NAMED_SPLIT_MARKERS.has(base)) return base + suffix
  const extension = /^tls_extension_start:(\d+)$/.exec(base)
  if (extension && Number(extension[1]) <= 65535) {
    return 'tls_extension_start:' + Number(extension[1]) + suffix
  }
  const label = /^dns_label_(start|middle|end):(\d+)$/.exec(base)
  if (label && Number(label[2]) >= 1 && Number(label[2]) <= 127) {
    return 'dns_label_' + label[1] + ':' + Number(label[2]) + suffix
  }
  return null
}

function validSplitMarker(value: string, allowHttp: boolean) {
  const identity = splitMarkerIdentity(value)
  return identity !== null && (allowHttp || !identity.startsWith('http_'))
}

export function validateAntiDpiList(name: string, tokens: string[], numeric: boolean, min: number, max: number,
  maxItems: number, expectedCount?: number, minimumAfter?: number): boolean {
  if (tokens.length > maxItems || new Set(tokens).size !== tokens.length) return false
  if (!numeric) {
    const valid = tokens.every(token => token.length <= 63 && validSplitMarker(token, name !== 'sni_split'))
    return valid && new Set(tokens.map(splitMarkerIdentity)).size === tokens.length
  }
  if (!tokens.every(token => /^\d+$/.test(token))) return false
  const values = tokens.map(Number)
  if (!values.every(value => Number.isSafeInteger(value) && value >= min && value <= max)) return false
  if (['record_split_offsets', 'additional_write_boundaries', 'write_offsets'].includes(name) &&
      !values.every((value, index) => index === 0 || values[index - 1] < value)) return false
  if (name === 'additional_write_boundaries' && minimumAfter !== undefined &&
      !values.every(value => value > minimumAfter)) return false
  if (name === 'initial_order') {
    const count = expectedCount ?? 2
    return values.length === count && values.every(value => value >= 1 && value <= count) &&
      new Set(values).size === count
  }
  return true
}

export function parseAntiDpiListDraft(raw: string, name: string, numeric: boolean, min: number, max: number,
  maxItems: number, expectedCount?: number, minimumAfter?: number): Array<string | number> | undefined | null {
  if (!raw.trim()) return undefined
  const tokens = raw.split(/[,\n]/).map(item => item.trim())
  if (tokens.some(item => !item) ||
      !validateAntiDpiList(name, tokens, numeric, min, max, maxItems, expectedCount, minimumAfter)) return null
  return numeric ? tokens.map(Number) : tokens
}

const PIPELINE_PREPARE = [
  'tls_record_split', 'tls_client_hello_coalesce',
  'tls_client_hello_record_version', 'http_host_case',
]
const PIPELINE_WRITE = ['tcp_write_split', 'tcp_hostname_split', 'tcp_client_hello_chunk']

export function validateAntiDpiStrategyOptions(strategy: string, options: Record<string, unknown>): boolean {
  const count = (value: unknown) =>
    Array.isArray(value) ? value.length : typeof value === 'string' && value ? 1 : 0
  if (strategy === 'tls_record_split') {
    if (options.client_hello_chunk_bytes !== undefined &&
        (options.record_split_offsets !== undefined || options.sni_split !== undefined)) return false
    if (count(options.record_split_offsets) + count(options.sni_split) > 8) return false
  }
  if (['tcp_write_split', 'tcp_hostname_split', 'tcp_client_hello_chunk'].includes(strategy) &&
      options.inter_write_delay_ms !== undefined && options.inter_write_delays_ms !== undefined) return false
  if (strategy === 'tcp_write_split') {
    const boundaries = options.additional_write_boundaries
    const first = options.first_write_bytes === undefined ? 32 : options.first_write_bytes
    if (boundaries !== undefined && (!Array.isArray(boundaries) || boundaries.length > 7 ||
        typeof first !== 'number' || !Number.isSafeInteger(first) || first < 1 ||
        boundaries.some(value => typeof value !== 'number' || value <= first))) return false
  }
  if (strategy === 'tcp_hostname_split') {
    const points = options.points === undefined ? ['middle'] : options.points
    if (!Array.isArray(points) || points.length === 0 || points.length + count(options.write_offsets) > 8) return false
  }
  if (strategy === 'http_host_case') {
    if (options.trim_host_ows === true && options.move_host_space_to_user_agent === true) return false
    const spelling = options.host_spelling
    if (spelling !== undefined && (typeof spelling !== 'string' || spelling.toLowerCase() !== 'host')) return false
    return typeof spelling === 'string' && spelling.length > 0 || options.mix_domain_case === true ||
      options.trim_host_ows === true || options.move_host_space_to_user_agent === true ||
      options.host_trailing_dot === true || options.host_trailing_tab === true ||
      typeof options.host_padding_bytes === 'number' && Number.isSafeInteger(options.host_padding_bytes) &&
        options.host_padding_bytes >= 1 && options.host_padding_bytes <= 2048
  }
  if (strategy !== 'tcp_pipeline') return true
  const prepare = options.prepare
  if (!prepare || typeof prepare !== 'object' || Array.isArray(prepare)) return false
  const prepareOptions = prepare as Record<string, unknown>
  const prepareStrategy = prepareOptions.strategy
  if (typeof prepareStrategy !== 'string' || !PIPELINE_PREPARE.includes(prepareStrategy)) return false
  const nestedPrepare = Object.fromEntries(Object.entries(prepareOptions).filter(([key]) => key !== 'strategy'))
  if (!validateAntiDpiStrategyOptions(prepareStrategy, nestedPrepare)) return false
  const writes = PIPELINE_WRITE.filter(name => options[name] &&
    typeof options[name] === 'object' && !Array.isArray(options[name]))
  return writes.length === 1 &&
    validateAntiDpiStrategyOptions(writes[0], options[writes[0]] as Record<string, unknown>)
}
