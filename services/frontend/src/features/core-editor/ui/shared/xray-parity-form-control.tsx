import { FormControl } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Badge } from '@/shared/ui/badge'
import { StringArrayPopoverInput } from '@/shared/ui/string-array-popover-input'
import { StringTagPicker } from '@/shared/ui/string-tag-picker'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { Textarea } from '@/shared/ui/textarea'
import { Button } from '@/shared/ui/button'
import { TcpHeaderObfuscationForm } from './tcp-header-obfuscation-form'
import type { XrayGeneratedFormField } from '@waylane/xray-config-kit'
import { inferParityFieldMode, stringifyJsonFormRecord, TLS_CURVE_PREFERENCE_OPTIONS, type ParityFieldMode } from '../../lib/xray-parity-value'
import { cn } from '@/shared/lib/utils'
import { Plus, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useState } from 'react'

/** Tags available from the current profile — used to render pickers for routing / balancer parity fields. */
export type XrayProfileTagOptions = {
  readonly outboundTags: readonly string[]
  readonly inboundTags: readonly string[]
  readonly balancerTags: readonly string[]
}

export interface XrayParityFormControlProps {
  field: XrayGeneratedFormField
  value: string
  onChange: (next: string) => void
  disabled?: boolean
  className?: string
  renderBooleanAsToggleRow?: boolean
  profileTagOptions?: XrayProfileTagOptions
  /** Optional input placeholder (plain text; not i18n). Used for scalar inputs, string lists, and JSON textarea fallback. */
  placeholder?: string
}

/** Normalizes Go/JSON field names for `coreEditor.transportFields.<key>` labels. */
export function normalizeXrayParityFieldKey(field: XrayGeneratedFormField): string {
  return String(field.go || field.json || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase()
}

/** Product / protocol names spelled the same in every locale — omit from JSON, render as plain text. */
const TRANSPORT_FIELD_LOCALE_INVARIANT_LABELS: Readonly<Record<string, string>> = {
  spiderx: 'Spider X',
}

export function transportParityFieldLabel(field: XrayGeneratedFormField, t: (key: string, o?: { defaultValue?: string }) => string): string {
  const key = normalizeXrayParityFieldKey(field)
  const invariant = TRANSPORT_FIELD_LOCALE_INVARIANT_LABELS[key]
  if (invariant !== undefined) return invariant
  return t(`coreEditor.transportFields.${key}`, { defaultValue: field.go || field.json || '' })
}

function normalizeFieldName(field: XrayGeneratedFormField): string {
  return normalizeXrayParityFieldKey(field)
}

function parseRangeValue(value: string): { min: string; max: string } {
  const raw = value.trim()
  if (!raw) return { min: '', max: '' }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed === 'object' && parsed !== null) {
      const record = parsed as Record<string, unknown>
      const min = record.min ?? record.from ?? record.start ?? ''
      const max = record.max ?? record.to ?? record.end ?? ''
      return { min: String(min), max: String(max) }
    }
  } catch {
    // Keep parsing with text format.
  }

  const match = raw.match(/^\s*(-?\d+)\s*[-,:]\s*(-?\d+)\s*$/)
  if (!match) return { min: raw, max: '' }
  return { min: match[1], max: match[2] }
}

function buildRangeValue(min: string, max: string): string {
  const left = min.trim()
  const right = max.trim()
  if (!left && !right) return ''
  if (!right) return left
  if (!left) return right
  return `${left}-${right}`
}

function parseStringListValue(value: string): string[] {
  const raw = value.trim()
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) {
      return parsed.map(item => String(item).trim()).filter(Boolean)
    }
  } catch {
    // Keep parsing with text format.
  }
  return value
    .split(/[\n,]+/)
    .map(item => item.trim())
    .filter(Boolean)
}

function stringifyStringListValue(items: string[]): string {
  return items.join('\n')
}

const paritySelectValues = new Map([
  ['mode', ['auto', 'packet-up', 'stream-up', 'stream-one']],
  ['uplinkhttpmethod', ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']],
  ['xpaddingmethod', ['repeat-x', 'tokenish']],
  ['xpaddingplacement', ['queryInHeader', 'query', 'header', 'cookie']],
  ['sessionplacement', ['path', 'query', 'header', 'cookie']],
  ['seqplacement', ['path', 'query', 'header', 'cookie']],
])

function selectOptionsForField(field: XrayGeneratedFormField): string[] | null {
  const key = normalizeFieldName(field)
  if (key.includes('minversion') || key.includes('maxversion') || key === 'version') return ['1.0', '1.1', '1.2', '1.3']
  if (key.includes('fingerprint')) {
    return ['chrome', 'firefox', 'safari', 'ios', 'android', 'edge', '360', 'qq', 'random', 'randomized', 'randomizednoalpn', 'unsafe']
  }
  return paritySelectValues.get(key) ?? null
}

export function isBooleanParityField(field: XrayGeneratedFormField): boolean {
  const key = normalizeFieldName(field)
  return field.type === 'bool' || key === 'xpaddingobfsmode'
}

export function isStringMapField(field: XrayGeneratedFormField): boolean {
  const key = normalizeFieldName(field)
  return key === 'requestheaders' || key === 'responseheaders' || key === 'headers' || key === 'attributes'
}

export function isWebhookField(field: XrayGeneratedFormField): boolean {
  const key = normalizeFieldName(field)
  return key === 'webhook'
}

export function isJsonRawMessageField(field: XrayGeneratedFormField): boolean {
  const key = normalizeFieldName(field)
  return key === 'obfuscationheaders' || key === 'headerconfig'
}

function parseStringMapEntries(value: string): Array<{ key: string; value: string }> | null {
  const raw = value.trim()
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return Object.entries(parsed as Record<string, unknown>).map(([k, v]) => ({
      key: String(k),
      value: v == null ? '' : String(v),
    }))
  } catch {
    return null
  }
}

function stringifyStringMapEntries(entries: Array<{ key: string; value: string }>): string {
  const next: Record<string, string> = {}
  for (const entry of entries) {
    const key = entry.key.trim()
    if (!key) continue
    next[key] = entry.value
  }
  if (Object.keys(next).length === 0) return ''
  return JSON.stringify(next, null, 2)
}

function parseJsonObject(value: string): Record<string, unknown> | null {
  const raw = value.trim()
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

function parsePrimitive(raw: string): unknown {
  const t = raw.trim()
  if (!t) return ''
  if (t === 'true') return true
  if (t === 'false') return false
  if (t === 'null') return null
  const num = Number(t)
  if (Number.isFinite(num) && /^-?\d+(\.\d+)?$/.test(t)) return num
  return raw
}

function tagPickerSpec(normalizedKey: string, mode: ParityFieldMode, o: XrayProfileTagOptions | undefined): { kind: 'single' | 'multi'; options: readonly string[] } | null {
  if (!o) return null
  if (normalizedKey === 'outboundtag' && mode === 'scalar') {
    return { kind: 'single', options: o.outboundTags }
  }
  if (normalizedKey === 'balancertag' && mode === 'scalar') {
    return { kind: 'single', options: o.balancerTags }
  }
  if (normalizedKey === 'fallbacktag' && mode === 'scalar') {
    return { kind: 'single', options: o.outboundTags }
  }
  if ((normalizedKey === 'inboundtag' || normalizedKey === 'sourcetag') && mode === 'stringList') {
    return { kind: 'multi', options: o.inboundTags }
  }
  if (normalizedKey === 'selector' && mode === 'stringList') {
    return { kind: 'multi', options: o.outboundTags }
  }
  return null
}

const ALPN_OPTIONS = ['h3', 'h2', 'http/1.1'] as const
const TLS_CIPHER_SUITES_RECOMMENDED =
  'TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256:TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256:TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384:TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384:TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256:TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256'

function normalizedJsonFormValue(value: string): string {
  const parsed = parseJsonObject(value)
  return parsed ? stringifyJsonFormRecord(parsed) : value.trim()
}

function XrayParityDraftFormControl(props: XrayParityFormControlProps) {
  const [draft, setDraft] = useState({ source: props.value, value: props.value })
  let value = draft.value
  if (props.value !== draft.source) {
    // Parent patches prune empty values. Keep unfinished rows when that patch is echoed back.
    value = normalizedJsonFormValue(props.value) === normalizedJsonFormValue(draft.value) ? draft.value : props.value
    setDraft({ source: props.value, value })
  }
  return (
    <XrayParityFormControlContent
      {...props}
      value={value}
      onChange={next => {
        setDraft({ source: props.value, value: next })
        props.onChange(next)
      }}
    />
  )
}

/** Renders a single parity metadata field (scalar input, multiline list, or JSON). */
export function XrayParityFormControl(props: XrayParityFormControlProps) {
  if (isStringMapField(props.field) || isWebhookField(props.field)) {
    return <XrayParityDraftFormControl key={`${props.field.go}:${props.field.json}`} {...props} />
  }
  return <XrayParityFormControlContent {...props} />
}

function parseTcpHeaderControl(key: string, value: string) {
  if (key !== 'obfuscationheaders') return undefined
  try { return { parsed: value.trim() ? JSON.parse(value) : null } }
  catch { return undefined }
}

function ParityTcpHeaders({ parsed, onChange, className }: XrayParityFormControlProps & { parsed: any }) {
  const update = (next: unknown) => {
    if (next == null) onChange('')
    else if (typeof next === 'object' && !Array.isArray(next)) onChange(stringifyJsonFormRecord(next as Record<string, unknown>))
    else onChange(JSON.stringify(next, null, 2))
  }
  return (
    <FormControl className={className}>
      <TcpHeaderObfuscationForm currentValue={parsed} onValueChange={update} />
    </FormControl>
  )
}

function ParityCommonControl(props: XrayParityFormControlProps, key: string) {
  const { field, value } = props
  if (isBooleanParityField(field)) return <ParityBoolean {...props} />
  if (field.type === 'Int32Range' || key === 'xpaddingbytes') return <ParityRange {...props} />
  const selectOptions = selectOptionsForField(field)
  if (selectOptions) return <ParitySelect {...props} selectOptions={selectOptions} />
  const raw = parseTcpHeaderControl(key, value)
  if (raw) return <ParityTcpHeaders {...props} parsed={raw.parsed} />
  if (isStringMapField(field)) {
    const entries = parseStringMapEntries(value)
    if (entries) return <ParityStringMap {...props} entries={entries} />
  }
  return null
}

function ParityNamedControl(props: XrayParityFormControlProps, key: string) {
  if (key === 'curvepreferences') return <ParityCurveList {...props} />
  if (key === 'alpn') return <ParityAlpnList {...props} />
  if (key === 'ciphersuites') return <ParityCipherSuite {...props} />
  if (props.field.type.includes('PortList')) return <ParityPortList {...props} />
  if (props.field.type.includes('NetworkList')) return <ParityNetworkList {...props} />
  if (key === 'protocols') return <ParityProtocolList {...props} />
  return null
}

function XrayParityFormControlContent(props: XrayParityFormControlProps) {
  const key = normalizeFieldName(props.field)
  const specialized = ParityCommonControl(props, key) ?? ParityNamedControl(props, key)
  if (specialized) return specialized
  const mode = inferParityFieldMode(props.field)
  if (mode === 'stringList') return <ParityStringList {...props} />
  if (isWebhookField(props.field)) return <ParityWebhook {...props} />
  if (mode === 'json') return <ParityJsonMap {...props} />
  return <ParityScalar {...props} />
}

function ParityBoolean({ field, value, onChange, disabled, className, renderBooleanAsToggleRow }: XrayParityFormControlProps) {
  const { t } = useTranslation()
  const checked = value === 'true' || value === '1'
  if (renderBooleanAsToggleRow) {
    return (
      <FormControl>
        <div
          className={cn('flex h-10 cursor-pointer items-center justify-between gap-3 rounded-lg border px-3', className)}
          onClick={() => {
            if (!disabled) onChange(checked ? 'false' : 'true')
          }}
        >
          <span className="truncate text-sm font-medium">{transportParityFieldLabel(field, t)}</span>
          <div className="flex shrink-0 items-center" onClick={e => e.stopPropagation()}>
            <Switch checked={checked} onCheckedChange={next => onChange(next ? 'true' : 'false')} disabled={disabled} />
          </div>
        </div>
      </FormControl>
    )
  }
  return (
    <FormControl>
      <div className={cn('flex h-10 items-center rounded-md border px-3', className)}>
        <Switch checked={checked} onCheckedChange={next => onChange(next ? 'true' : 'false')} disabled={disabled} />
      </div>
    </FormControl>
  )
}

function ParityRange({ value, onChange, disabled, className }: XrayParityFormControlProps) {
  const { t } = useTranslation()
  const { min, max } = parseRangeValue(value)
  return (
    <FormControl>
      <div className={cn('grid w-full min-w-0 grid-cols-2 gap-2', className)}>
        <Input
          type="number"
          dir="ltr"
          inputMode="numeric"
          placeholder={t('coreEditor.parityUi.rangeMinPlaceholder', { defaultValue: 'Min' })}
          value={min}
          onChange={e => onChange(buildRangeValue(e.target.value, max))}
          disabled={disabled}
          className="w-full min-w-0 text-xs"
        />
        <Input
          type="number"
          dir="ltr"
          inputMode="numeric"
          placeholder={t('coreEditor.parityUi.rangeMaxPlaceholder', { defaultValue: 'Max' })}
          value={max}
          onChange={e => onChange(buildRangeValue(min, e.target.value))}
          disabled={disabled}
          className="w-full min-w-0 text-xs"
        />
      </div>
    </FormControl>
  )
}

function ParitySelect({ value, onChange, disabled, className, placeholder, selectOptions }: XrayParityFormControlProps & { selectOptions: string[] }) {
  const { t } = useTranslation()
  const hasCustomValue = value.trim().length > 0 && !selectOptions.includes(value)
  return (
    <FormControl>
      <Select value={value || '__empty__'} onValueChange={next => onChange(next === '__empty__' ? '' : next)} disabled={disabled}>
        <SelectTrigger className={cn('h-10 w-full min-w-0', className)}>
          <SelectValue placeholder={placeholder ?? t('coreEditor.parityUi.selectValuePlaceholder', { defaultValue: 'Select value' })} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__empty__">{t('coreEditor.parityUi.selectDefault', { defaultValue: 'Default' })}</SelectItem>
          {hasCustomValue && <SelectItem value={value}>{value}</SelectItem>}
          {selectOptions.map(option => (
            <SelectItem key={option} value={option}>
              {option}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormControl>
  )
}

function ParityCurveList({ value, onChange, disabled, className }: XrayParityFormControlProps) {
  const { t } = useTranslation()
  const selected = parseStringListValue(value)
  const allowed = new Set<string>(TLS_CURVE_PREFERENCE_OPTIONS as readonly string[])
  const unknown = selected.filter(s => !allowed.has(s))
  const knownOrdered = (TLS_CURVE_PREFERENCE_OPTIONS as readonly string[]).filter(opt => selected.includes(opt))
  const display = [...knownOrdered, ...unknown]

  return (
    <FormControl>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="outline" role="combobox" className={cn('h-auto min-h-[40px] w-full justify-between p-2', className)} disabled={disabled}>
            <div className="flex flex-1 flex-wrap gap-2">
              {display.length > 0 ? (
                display.map(curve => (
                  <Badge key={curve} variant={allowed.has(curve) ? 'secondary' : 'outline'} className="flex items-center gap-1">
                    {curve}
                    <X
                      className="hover:text-destructive h-3 w-3 cursor-pointer"
                      onClick={e => {
                        e.stopPropagation()
                        onChange(stringifyStringListValue(selected.filter(p => p !== curve)))
                      }}
                    />
                  </Badge>
                ))
              ) : (
                <span className="text-muted-foreground text-sm">
                  {t('coreEditor.field.curvePreferencesPlaceholder', {
                    defaultValue: 'Select TLS curves (ECDHE)',
                  })}
                </span>
              )}
            </div>
          </Button>
        </PopoverTrigger>
        <PopoverContent className="min-w-56 p-1 sm:min-w-72" align="start">
          <p className="text-muted-foreground px-2 pt-1 pb-1 text-[11px] leading-snug">
            {t('coreEditor.field.curvePreferencesHint', {
              defaultValue: 'Only documented Xray curve names can be added. Unsupported values from JSON are shown above and can be removed.',
            })}
          </p>
          <div className="space-y-1">
            {TLS_CURVE_PREFERENCE_OPTIONS.map(curve => {
              const isSelected = selected.includes(curve)
              return (
                <div
                  key={curve}
                  onClick={() => {
                    if (disabled) return
                    const next = isSelected ? selected.filter(p => p !== curve) : [...selected, curve]
                    onChange(stringifyStringListValue(next))
                  }}
                  className="hover:bg-accent flex cursor-pointer items-center gap-2 rounded-sm p-2"
                >
                  <div className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border', isSelected ? 'border-primary bg-primary' : 'border-muted')}>
                    {isSelected && <X className="text-primary-foreground h-3 w-3" />}
                  </div>
                  <span className="text-sm">{curve}</span>
                </div>
              )
            })}
          </div>
        </PopoverContent>
      </Popover>
    </FormControl>
  )
}

function ParityAlpnList({ value, onChange, disabled, className }: XrayParityFormControlProps) {
  const { t } = useTranslation()
  const selected = parseStringListValue(value)
  return (
    <FormControl>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="outline" role="combobox" className={cn('h-auto min-h-[40px] w-full justify-between p-2', className)} disabled={disabled}>
            <div className="flex flex-1 flex-wrap gap-2">
              {selected.length > 0 ? (
                selected.map(protocol => (
                  <Badge key={protocol} variant="secondary" className="flex items-center gap-1">
                    {protocol}
                    <X
                      className="hover:text-destructive h-3 w-3 cursor-pointer"
                      onClick={e => {
                        e.stopPropagation()
                        onChange(stringifyStringListValue(selected.filter(p => p !== protocol)))
                      }}
                    />
                  </Badge>
                ))
              ) : (
                <span className="text-muted-foreground text-sm">{t('coreEditor.field.selectAlpnProtocols', { defaultValue: 'Select ALPN protocols' })}</span>
              )}
            </div>
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-full p-1" align="start">
          <div className="space-y-1">
            {ALPN_OPTIONS.map(protocol => {
              const isSelected = selected.includes(protocol)
              return (
                <div
                  key={protocol}
                  onClick={() => {
                    if (disabled) return
                    const next = isSelected ? selected.filter(p => p !== protocol) : [...selected, protocol]
                    onChange(stringifyStringListValue(next))
                  }}
                  className="hover:bg-accent flex cursor-pointer items-center gap-2 rounded-sm p-2"
                >
                  <div className={cn('mr-2 flex h-4 w-4 items-center justify-center rounded-sm border', isSelected ? 'border-primary bg-primary' : 'border-muted')}>
                    {isSelected && <X className="text-primary-foreground h-3 w-3" />}
                  </div>
                  {protocol}
                </div>
              )
            })}
          </div>
        </PopoverContent>
      </Popover>
    </FormControl>
  )
}

function ParityCipherSuite({ value, onChange, disabled, className }: XrayParityFormControlProps) {
  const { t } = useTranslation()
  const current = value.trim()
  const resolvedValue = !current ? '__auto__' : current === TLS_CIPHER_SUITES_RECOMMENDED ? '__recommended__' : '__custom__'
  return (
    <FormControl>
      <Select
        value={resolvedValue}
        onValueChange={next => {
          if (next === '__auto__') onChange('')
          else if (next === '__recommended__') onChange(TLS_CIPHER_SUITES_RECOMMENDED)
        }}
        disabled={disabled}
      >
        <SelectTrigger className={cn('h-10 w-full min-w-0', className)}>
          <SelectValue placeholder={t('coreEditor.parityUi.selectAuto', { defaultValue: 'Auto' })} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__auto__">{t('coreEditor.parityUi.selectAuto', { defaultValue: 'Auto' })}</SelectItem>
          <SelectItem value="__recommended__">{t('coreEditor.parityUi.selectRecommended', { defaultValue: 'Recommended' })}</SelectItem>
          {resolvedValue === '__custom__' && <SelectItem value="__custom__">{t('coreEditor.parityUi.selectCustomFromJson', { defaultValue: 'Custom (from JSON)' })}</SelectItem>}
        </SelectContent>
      </Select>
    </FormControl>
  )
}

function ParityPortList({ value, onChange, disabled, className }: XrayParityFormControlProps) {
  const { t } = useTranslation()
  return (
    <FormControl>
      <Input
        className={cn('w-full min-w-0 text-xs', className)}
        dir="ltr"
        placeholder={t('coreEditor.parityUi.portListPlaceholder', { defaultValue: 'e.g. 53,443,1000-2000' })}
        value={value}
        onChange={e => onChange(e.target.value)}
        disabled={disabled}
      />
    </FormControl>
  )
}

function ParityNetworkList({ value, onChange, disabled, className }: XrayParityFormControlProps) {
  const { t } = useTranslation()
  return (
    <FormControl>
      <Select value={value || '__empty__'} onValueChange={next => onChange(next === '__empty__' ? '' : next)} disabled={disabled}>
        <SelectTrigger className={cn('h-10 w-full min-w-0', className)}>
          <SelectValue placeholder={t('coreEditor.parityUi.networkAny', { defaultValue: 'Any' })} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__empty__">{t('coreEditor.parityUi.networkAny', { defaultValue: 'Any' })}</SelectItem>
          <SelectItem value="tcp">TCP</SelectItem>
          <SelectItem value="udp">UDP</SelectItem>
          <SelectItem value="tcp,udp">TCP + UDP</SelectItem>
        </SelectContent>
      </Select>
    </FormControl>
  )
}

function ParityProtocolList({ value, onChange, disabled, className }: XrayParityFormControlProps) {
  const { t } = useTranslation()
  const ROUTING_PROTOCOL_OPTIONS = ['http', 'tls', 'quic', 'bittorrent'] as const
  const selected = parseStringListValue(value)
  return (
    <FormControl>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="outline" role="combobox" className={cn('h-auto min-h-[40px] w-full justify-between p-2', className)} disabled={disabled}>
            <div className="flex flex-1 flex-wrap gap-1.5">
              {selected.length > 0 ? (
                selected.map(p => (
                  <Badge key={p} variant="secondary" className="flex items-center gap-1">
                    {p}
                    <X
                      className="hover:text-destructive h-3 w-3 cursor-pointer"
                      onClick={e => {
                        e.stopPropagation()
                        onChange(stringifyStringListValue(selected.filter(x => x !== p)))
                      }}
                    />
                  </Badge>
                ))
              ) : (
                <span className="text-muted-foreground text-sm">{t('coreEditor.parityUi.protocolAny', { defaultValue: 'Any protocol' })}</span>
              )}
            </div>
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-full p-1" align="start">
          <div className="space-y-1">
            {ROUTING_PROTOCOL_OPTIONS.map(p => {
              const isSelected = selected.includes(p)
              return (
                <div
                  key={p}
                  onClick={() => {
                    if (disabled) return
                    const next = isSelected ? selected.filter(x => x !== p) : [...selected, p]
                    onChange(stringifyStringListValue(next))
                  }}
                  className="hover:bg-accent flex cursor-pointer items-center gap-2 rounded-sm p-2"
                >
                  <div className={cn('flex h-4 w-4 items-center justify-center rounded-sm border', isSelected ? 'border-primary bg-primary' : 'border-muted')}>
                    {isSelected && <X className="text-primary-foreground h-3 w-3" />}
                  </div>
                  <span className="text-sm">{p}</span>
                </div>
              )
            })}
          </div>
        </PopoverContent>
      </Popover>
    </FormControl>
  )
}

function ParityStringList({ field, value, onChange, disabled, className, profileTagOptions, placeholder }: XrayParityFormControlProps) {
  const mode = inferParityFieldMode(field)
  const key = normalizeFieldName(field)
  const { t } = useTranslation()
  const pick = tagPickerSpec(key, mode, profileTagOptions)
  if (pick?.kind === 'multi') {
    return (
      <FormControl>
        <StringTagPicker
          mode="multi"
          options={pick.options}
          valueMulti={parseStringListValue(value)}
          onChangeMulti={next => onChange(stringifyStringListValue(next))}
          emptyHint={t('coreEditor.tagPicker.emptyMulti', { defaultValue: 'No inbound tags in this profile. Type below to add custom tags.' })}
          placeholder={t('coreEditor.tagPicker.addFromList', { defaultValue: 'Choose or add tags…' })}
          clearAllLabel={t('coreEditor.tagPicker.clearAll', { defaultValue: 'Clear all' })}
          addButtonLabel={t('coreEditor.tagPicker.addCustomTagShort', { defaultValue: 'Add tag' })}
          disabled={disabled}
          className={className}
        />
      </FormControl>
    )
  }
  return (
    <FormControl>
      <StringArrayPopoverInput
        value={parseStringListValue(value)}
        onChange={next => onChange(stringifyStringListValue(next))}
        placeholder={placeholder ?? t('coreEditor.stringArrayPopover.noValuesPlaceholder', { defaultValue: 'No values' })}
        addPlaceholder={t('arrayInput.addPlaceholder')}
        addButtonLabel={t('arrayInput.addButton')}
        itemsLabel={t('arrayInput.items')}
        emptyMessage={t('coreEditor.stringArrayPopover.emptyNoItems', { defaultValue: 'No items added.' })}
        duplicateErrorMessage={t('arrayInput.duplicateError')}
        clickToEditTitle={t('arrayInput.clickToEdit')}
        editItemTitle={t('arrayInput.editItem')}
        removeItemTitle={t('arrayInput.removeItem')}
        saveEditTitle={t('arrayInput.saveEdit')}
        cancelEditTitle={t('arrayInput.cancelEdit')}
        className={className}
        disabled={disabled}
      />
    </FormControl>
  )
}

interface ParityNamedEntry { key: string; value: string }
interface ParityEditableRowProps {
  entry: ParityNamedEntry
  disabled?: boolean
  keyLabel: string
  valueLabel: string
  remountValue?: boolean
  rename: (key: string) => void
  update: (value: string) => void
  remove: () => void
}

function ParityEditableRow({ entry, disabled, keyLabel, valueLabel, remountValue, rename, update, remove }: ParityEditableRowProps) {
  return (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
      <Input dir="ltr" className="min-h-9 min-w-[7rem] flex-1 text-xs sm:min-w-[8rem]" defaultValue={entry.key}
        onBlur={event => { if (event.target.value !== entry.key) rename(event.target.value) }}
        disabled={disabled} placeholder={keyLabel} />
      <Input dir="ltr" className="min-h-9 min-w-0 flex-[2] text-xs" key={remountValue ? entry.value : undefined} defaultValue={entry.value}
        onBlur={event => { if (event.target.value !== entry.value) update(event.target.value) }}
        disabled={disabled} placeholder={valueLabel} />
      <Button type="button" variant="ghost" size="icon"
        className="size-9 shrink-0 self-center border-red-500/20 transition-colors hover:border-red-500 hover:bg-red-50 dark:hover:bg-red-950/20"
        onClick={remove} disabled={disabled}>
        <Trash2 className="text-red-500" />
      </Button>
    </div>
  )
}

function appendHeaderEntry(entries: ParityNamedEntry[], prefix: string) {
  let suffix = entries.length + 1
  while (entries.some(entry => entry.key === `${prefix}_${suffix}`)) suffix += 1
  return [...entries, { key: `${prefix}_${suffix}`, value: '' }]
}

interface ParityHeadersProps {
  entries: ParityNamedEntry[]
  disabled?: boolean
  prefix: string
  emptyText: string
  heading?: string
  change: (entries: ParityNamedEntry[]) => void
}

function ParityHeaderRows({ entries, disabled, emptyText, change }: ParityHeadersProps) {
  const { t } = useTranslation()
  const keyLabel = t('coreEditor.inbound.tcp.header.name', { defaultValue: 'Header name' })
  const valueLabel = t('coreEditor.inbound.tcp.header.value', { defaultValue: 'Header value' })
  const updateEntry = (index: number, patch: Partial<ParityNamedEntry>) =>
    change(entries.map((entry, current) => current === index ? { ...entry, ...patch } : entry))
  if (!entries.length) return <div className="text-muted-foreground rounded-md border border-dashed px-3 py-2 text-xs">{emptyText}</div>
  return <div className="flex flex-col gap-2">
    {entries.map((entry, index) => <ParityEditableRow key={`${entry.key}-${index}`} entry={entry} disabled={disabled}
      keyLabel={keyLabel} valueLabel={valueLabel} remountValue
      rename={key => updateEntry(index, { key })} update={value => updateEntry(index, { value })}
      remove={() => change(entries.filter((_, current) => current !== index))} />)}
  </div>
}

function ParityHeadersEditor(props: ParityHeadersProps) {
  const { entries, prefix, disabled, heading, change } = props
  return <>
    <div className={cn('flex items-center', heading ? 'justify-between' : 'justify-end')}>
      {heading && <span className="text-xs font-medium">{heading}</span>}
      <Button type="button" variant="outline" size="icon" className="size-7"
        onClick={() => change(appendHeaderEntry(entries, prefix))} disabled={disabled}><Plus /></Button>
    </div>
    <ParityHeaderRows {...props} />
  </>
}

function ParityStringMap({ entries, onChange, disabled, className }: XrayParityFormControlProps & { entries: ParityNamedEntry[] }) {
  const { t } = useTranslation()
  return (
    <FormControl>
      <div className={cn('flex flex-col gap-2', className)}>
        <ParityHeadersEditor entries={entries} disabled={disabled} prefix="header"
          emptyText={t('coreEditor.inbound.tcp.stringMapNoHeaders', { defaultValue: 'No headers yet. Click + to add one.' })}
          change={next => onChange(stringifyStringMapEntries(next))} />
      </div>
    </FormControl>
  )
}

function isWebhookValuePresent(value: unknown) {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.trim() !== ''
  if (typeof value === 'object' && !Array.isArray(value)) return Object.keys(value).length > 0
  return true
}

function webhookFieldValue(next: Record<string, unknown>) {
  const cleaned: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(next)) {
    if (isWebhookValuePresent(value)) cleaned[key] = value
  }
  return Object.keys(cleaned).length ? JSON.stringify(cleaned, null, 2) : ''
}

function webhookHeaderEntries(raw: unknown): ParityNamedEntry[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  return Object.entries(raw).map(([key, value]) => ({ key, value: value == null ? '' : String(value) }))
}

function webhookHeadersUpdate(parsed: Record<string, unknown>, entries: ParityNamedEntry[]) {
  const headers: Record<string, string> = {}
  for (const entry of entries) {
    const key = entry.key.trim()
    if (key) headers[key] = entry.value
  }
  const { headers: _drop, ...rest } = parsed
  void _drop
  return Object.keys(headers).length ? { ...rest, headers } : rest
}

function webhookDeduplicationUpdate(parsed: Record<string, unknown>, input: string) {
  const trimmed = input.trim()
  if (!trimmed) {
    const { deduplication: _drop, ...rest } = parsed
    void _drop
    return rest
  }
  const number = Number(trimmed)
  return { ...parsed, deduplication: Number.isFinite(number) && /^-?\d+(\.\d+)?$/.test(trimmed) ? number : trimmed }
}

function webhookDeduplicationDisplay(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return typeof value === 'string' ? value : ''
}

function ParityWebhook({ value, onChange, className, disabled }: XrayParityFormControlProps) {
  const { t } = useTranslation()
  const parsed = parseJsonObject(value) ?? {}
  const url = typeof parsed.url === 'string' ? parsed.url : ''
  const deduplication = webhookDeduplicationDisplay(parsed.deduplication)
  const write = (next: Record<string, unknown>) => onChange(webhookFieldValue(next))
  return (
    <FormControl>
      <div className={cn('bg-muted/20 flex flex-col gap-3 rounded-md border p-3', className)}>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">{t('coreEditor.routing.webhook.url', { defaultValue: 'URL' })}</span>
          <Input dir="ltr" className="h-9 min-w-0 text-xs" value={url}
            placeholder={t('coreEditor.routing.webhook.urlPlaceholder', { defaultValue: 'https://example.com/alert or /var/run/webhook.sock' })}
            onChange={event => write({ ...parsed, url: event.target.value })} disabled={disabled} />
          <span className="text-muted-foreground text-[11px] leading-snug">
            {t('coreEditor.routing.webhook.urlHint', {
              defaultValue: 'HTTP(S) URL or a Unix socket path. Use sock:/path for the root, sock:/path:/endpoint to target a specific endpoint.',
            })}
          </span>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">{t('coreEditor.routing.webhook.deduplication', { defaultValue: 'Deduplication (seconds)' })}</span>
          <Input type="number" dir="ltr" inputMode="numeric" className="h-9 min-w-0 text-xs" value={deduplication} placeholder="0"
            onChange={event => write(webhookDeduplicationUpdate(parsed, event.target.value))} disabled={disabled} />
          <span className="text-muted-foreground text-[11px] leading-snug">
            {t('coreEditor.routing.webhook.deduplicationHint', { defaultValue: 'Time window for ignoring duplicate events. Leave empty to disable.' })}
          </span>
        </div>
        <div className="flex flex-col gap-1.5">
          <ParityHeadersEditor entries={webhookHeaderEntries(parsed.headers)} disabled={disabled} prefix="Header"
            heading={t('coreEditor.routing.webhook.headers', { defaultValue: 'Headers' })}
            emptyText={t('coreEditor.routing.webhook.headersEmpty', { defaultValue: 'No headers. Click + to add one.' })}
            change={next => write(webhookHeadersUpdate(parsed, next))} />
        </div>
      </div>
    </FormControl>
  )
}

function renameJsonEntry(record: Record<string, unknown>, oldKey: string, rawName: string) {
  const newKey = rawName.trim()
  if (!newKey || newKey === oldKey) return null
  const next: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) next[key === oldKey ? newKey : key] = value
  return next
}

function jsonEntryValue(raw: string, trimmed: string) {
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('"')) {
    try { return JSON.parse(trimmed) as unknown }
    catch { /* Fall back to the original primitive text. */ }
  }
  return parsePrimitive(raw)
}

function writeJsonEntry(record: Record<string, unknown>, key: string, raw: string) {
  const next = { ...record }
  const trimmed = raw.trim()
  if (!trimmed) delete next[key]
  else next[key] = jsonEntryValue(raw, trimmed)
  return next
}

function appendJsonEntry(record: Record<string, unknown>) {
  let index = 1
  while (Object.prototype.hasOwnProperty.call(record, `key_${index}`)) index += 1
  return { ...record, [`key_${index}`]: '' }
}

function ParityJsonRows({ record, onChange, disabled, className }: XrayParityFormControlProps & { record: Record<string, unknown> }) {
  const { t } = useTranslation()
  const entries = Object.entries(record)
  const keyLabel = t('coreEditor.parityUi.jsonMapKeyPlaceholder', { defaultValue: 'Key' })
  const valueLabel = t('coreEditor.parityUi.jsonMapValuePlaceholder', { defaultValue: 'Value' })
  const write = (next: Record<string, unknown>) => onChange(stringifyJsonFormRecord(next))
  const rename = (oldKey: string, newKey: string) => {
    const next = renameJsonEntry(record, oldKey, newKey)
    if (next) write(next)
  }
  return <FormControl>
    <div className={cn('flex flex-col gap-2', className)}>
      <div className="flex items-center justify-end">
        <Button type="button" variant="outline" size="icon" className="size-7" disabled={disabled}
          onClick={() => write(appendJsonEntry(record))}><Plus /></Button>
      </div>
      <div className="flex flex-col gap-2">
        {entries.map(([key, value]) => <ParityEditableRow key={key} entry={{ key, value: typeof value === 'string' ? value : JSON.stringify(value) }}
          keyLabel={keyLabel} valueLabel={valueLabel} disabled={disabled}
          rename={next => rename(key, next)}
          update={next => write(writeJsonEntry(record, key, next))}
          remove={() => write(writeJsonEntry(record, key, ''))} />)}
      </div>
    </div>
  </FormControl>
}

function ParityJsonMap(props: XrayParityFormControlProps) {
  const { value, onChange, disabled, className, placeholder } = props
  const record = parseJsonObject(value)
  if (record && Object.keys(record).length > 0) return <ParityJsonRows {...props} record={record} />
  return (
    <FormControl>
      <Textarea rows={8} className={cn('w-full min-w-0 text-xs', className)} dir="ltr" value={value}
        onChange={event => onChange(event.target.value)} disabled={disabled} spellCheck={false} placeholder={placeholder} />
    </FormControl>
  )
}

function ParityScalar({ field, value, onChange, disabled, className, placeholder, profileTagOptions }: XrayParityFormControlProps) {
  const { t } = useTranslation()
  const key = normalizeFieldName(field)
  const mode = inferParityFieldMode(field)
  const pickScalar = tagPickerSpec(key, mode, profileTagOptions)
  if (pickScalar?.kind === 'single') {
    return (
      <FormControl>
        <StringTagPicker
          mode="single"
          options={pickScalar.options}
          valueSingle={value}
          onChangeSingle={onChange}
          placeholder={t('coreEditor.tagPicker.chooseTag', { defaultValue: 'Choose tag…' })}
          disabled={disabled}
          className={className}
        />
      </FormControl>
    )
  }
  return (
    <FormControl>
      <Input className={cn('h-10 w-full min-w-0 text-xs', className)} dir="ltr" value={value} onChange={e => onChange(e.target.value)} disabled={disabled} placeholder={placeholder} />
    </FormControl>
  )
}

