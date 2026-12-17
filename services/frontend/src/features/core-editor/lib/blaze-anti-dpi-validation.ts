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

const ORDERED_BOUNDARIES = ['record_split_offsets', 'additional_write_boundaries', 'write_offsets']

function validMarkers(name: string, tokens: string[]) {
  return tokens.every(token => token.length <= 63 && validSplitMarker(token, name !== 'sni_split')) &&
    new Set(tokens.map(splitMarkerIdentity)).size === tokens.length
}

function validInitialOrder(values: number[], count: number) {
  return values.length === count && values.every(value => value >= 1 && value <= count) && new Set(values).size === count
}

function validNumericSequence(name: string, values: number[], expectedCount?: number, minimumAfter?: number) {
  if (ORDERED_BOUNDARIES.includes(name) && !values.every((value, index) => index === 0 || values[index - 1] < value)) return false
  if (name === 'additional_write_boundaries' && minimumAfter !== undefined) return values.every(value => value > minimumAfter)
  return name !== 'initial_order' || validInitialOrder(values, expectedCount ?? 2)
}

export function validateAntiDpiList(name: string, tokens: string[], numeric: boolean, min: number, max: number,
  maxItems: number, expectedCount?: number, minimumAfter?: number): boolean {
  if (tokens.length > maxItems || new Set(tokens).size !== tokens.length) return false
  if (!numeric) return validMarkers(name, tokens)
  if (!tokens.every(token => /^\d+$/.test(token))) return false
  const values = tokens.map(Number)
  return values.every(value => Number.isSafeInteger(value) && value >= min && value <= max) &&
    validNumericSequence(name, values, expectedCount, minimumAfter)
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

type Options = Record<string, unknown>
type ValidateOptions = (options: Options) => boolean

function optionItemCount(value: unknown) {
  if (Array.isArray(value)) return value.length
  return typeof value === 'string' && value ? 1 : 0
}

function isOptions(value: unknown): value is Options {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function validateRecordSplitting(options: Options) {
  const hasMarkers = options.record_split_offsets !== undefined || options.sni_split !== undefined
  if (options.client_hello_chunk_bytes !== undefined && hasMarkers) return false
  return optionItemCount(options.record_split_offsets) + optionItemCount(options.sni_split) <= 8
}

function validateWriteSplitting(options: Options) {
  const boundaries = options.additional_write_boundaries
  const first = options.first_write_bytes === undefined ? 32 : options.first_write_bytes
  if (boundaries === undefined) return true
  if (!Array.isArray(boundaries) || boundaries.length > 7 || typeof first !== 'number' || !Number.isSafeInteger(first) || first < 1) return false
  return !boundaries.some(value => typeof value !== 'number' || value <= first)
}

function validateHostSplitting(options: Options) {
  const points = options.points === undefined ? ['middle'] : options.points
  return Array.isArray(points) && points.length > 0 && points.length + optionItemCount(options.write_offsets) <= 8
}

const validatesHostPadding = (bytes: unknown) =>
  typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 1 && bytes <= 2048

const hasOptionalHostChange = (options: Options) =>
  ['mix_domain_case', 'trim_host_ows', 'move_host_space_to_user_agent', 'host_trailing_dot', 'host_trailing_tab'].some(key => options[key] === true)

function validateHostCase(options: Options): boolean {
  if (options.trim_host_ows === true && options.move_host_space_to_user_agent === true) return false
  const spelling = options.host_spelling
  if (spelling !== undefined && (typeof spelling !== 'string' || spelling.toLowerCase() !== 'host')) return false
  return typeof spelling === 'string' || hasOptionalHostChange(options) || validatesHostPadding(options.host_padding_bytes)
}

function validatePipeline(options: Options) {
  if (!isOptions(options.prepare)) return false
  const { strategy, ...prepare } = options.prepare
  if (typeof strategy !== 'string' || !PIPELINE_PREPARE.includes(strategy) || !validateAntiDpiStrategyOptions(strategy, prepare)) return false
  const writes = PIPELINE_WRITE.filter(name => isOptions(options[name]))
  return writes.length === 1 && validateAntiDpiStrategyOptions(writes[0], options[writes[0]] as Options)
}

const validators: ReadonlyMap<string, ValidateOptions> = new Map([
  ['tls_record_split', validateRecordSplitting], ['tcp_write_split', validateWriteSplitting],
  ['tcp_hostname_split', validateHostSplitting], ['http_host_case', validateHostCase], ['tcp_pipeline', validatePipeline],
])

export function validateAntiDpiStrategyOptions(strategy: string, options: Options): boolean {
  if (PIPELINE_WRITE.includes(strategy) && options.inter_write_delay_ms !== undefined &&
      options.inter_write_delays_ms !== undefined) return false
  return validators.get(strategy)?.(options) ?? true
}
