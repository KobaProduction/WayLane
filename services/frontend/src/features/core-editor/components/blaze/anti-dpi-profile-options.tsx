import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { parseAntiDpiListDraft, validateAntiDpiList } from '../../kit/blaze-anti-dpi-validation'

type Options = Record<string, unknown>
type Strategy = { id: string; defaults: Record<string, unknown> }
type Translate = (key: string) => string

const PREPARE = ['tls_record_split', 'tls_client_hello_coalesce',
  'tls_client_hello_record_version', 'http_host_case']
const WRITE = ['tcp_write_split', 'tcp_hostname_split', 'tcp_client_hello_chunk']

function optionKey(name: string, prefix: string) {
  return prefix ? prefix + '.' + name : name
}

function NumberField({ name, value, min, max, disabled, tr, onChange, onValidityChange, onDraftChange, prefix = '' }: {
  name: string; value: unknown; min: number; max: number; disabled: boolean
  tr: Translate; onChange: (value: number | undefined) => void
  onValidityChange: (field: string, valid: boolean) => void; onDraftChange: () => void; prefix?: string
}) {
  const format = (input: unknown) => input === undefined ? '' : String(input)
  const [text, setText] = useState(() => format(value))
  const [invalid, setInvalid] = useState(false)
  const invalidDraft = useRef(false)
  const committedValue = useRef(format(value))
  useEffect(() => {
    const current = format(value)
    if (current !== committedValue.current) {
      committedValue.current = current
      invalidDraft.current = false
      setText(current)
    } else if (invalidDraft.current) return
    else setText(current)
    const valid = value === undefined || typeof value === 'number' &&
      Number.isSafeInteger(value) && value >= min && value <= max
    setInvalid(!valid)
    onValidityChange(optionKey(name, prefix), valid)
  }, [name, prefix, value, min, max, onValidityChange])
  useEffect(() => () => onValidityChange(optionKey(name, prefix), true), [name, prefix, onValidityChange])
  return <label className="block min-w-0 space-y-1 text-sm">
    <span>{tr('antiDpiOption_' + name)}</span>
    <Input type="number" inputMode="numeric" min={min} max={max} step={1}
      value={text} disabled={disabled}
      onChange={event => {
        onDraftChange()
        const raw = event.target.value
        setText(raw)
        if (!raw.trim()) {
          invalidDraft.current = false
          setInvalid(false)
          onValidityChange(optionKey(name, prefix), true)
          onChange(undefined)
          return
        }
        const parsed = Number(raw)
        const valid = Number.isSafeInteger(parsed) && parsed >= min && parsed <= max
        invalidDraft.current = !valid
        setInvalid(!valid)
        onValidityChange(optionKey(name, prefix), valid)
        if (valid) onChange(parsed)
      }} />
    <span className="block text-xs text-muted-foreground">{min}–{max}</span>
    {invalid && <span role="alert" className="block text-xs text-destructive">{tr('antiDpiFieldInvalid')}</span>}
  </label>
}

function ListField({ name, value, numeric, min, max, maxItems, disabled, tr,
  onChange, onValidityChange, onDraftChange, prefix = '', expectedCount, minimumAfter }: {
  name: string; value: unknown; numeric: boolean; min: number; max: number; maxItems: number
  disabled: boolean; tr: Translate; onChange: (value: Array<string | number> | undefined) => void
  onValidityChange: (field: string, valid: boolean) => void; onDraftChange: () => void; prefix?: string
  expectedCount?: number; minimumAfter?: number
}) {
  const format = (input: unknown) => Array.isArray(input) ? input.join(', ') : typeof input === 'string' ? input : ''
  const [text, setText] = useState(() => format(value))
  const draftText = useRef(format(value))
  const pendingValue = useRef<string | null>(null)
  const committedValue = useRef(format(value))
  const invalidDraft = useRef(false)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const [invalid, setInvalid] = useState(false)
  useEffect(() => {
    const current = format(value)
    if (pendingValue.current === current) {
      committedValue.current = current
      pendingValue.current = null
      invalidDraft.current = false
    } else if (current !== committedValue.current) {
      committedValue.current = current
      pendingValue.current = null
      invalidDraft.current = false
      draftText.current = current
      setText(current)
    } else if (invalidDraft.current) {
      const draft = parseAntiDpiListDraft(draftText.current, name, numeric, min, max,
        maxItems, expectedCount, minimumAfter)
      if (draft === null) {
        setInvalid(true)
        onValidityChange(optionKey(name, prefix), false)
        return
      }
      invalidDraft.current = false
      setInvalid(false)
      onValidityChange(optionKey(name, prefix), true)
      if (draft !== undefined) {
        const formatted = draft.join(', ')
        pendingValue.current = formatted
        onChangeRef.current(draft)
      }
      return
    }
    const tokens = Array.isArray(value) ? value.map(String) : typeof value === 'string' && value ? [value] : []
    const valid = (name !== 'points' || value === undefined || Array.isArray(value)) &&
      (!current || validateAntiDpiList(name, tokens, numeric, min, max, maxItems, expectedCount, minimumAfter))
    setInvalid(!valid)
    onValidityChange(optionKey(name, prefix), valid)
  }, [value, name, numeric, min, max, maxItems, expectedCount, minimumAfter, prefix, onValidityChange])
  useEffect(() => () => onValidityChange(optionKey(name, prefix), true), [name, prefix, onValidityChange])
  return <label className="block min-w-0 space-y-1 text-sm">
    <span>{tr('antiDpiOption_' + name)}</span>
    <Input value={text} dir="ltr" disabled={disabled}
      placeholder={numeric ? '4, 12, 24' : 'middle, sni_extension_data_start+1'}
      onChange={event => {
        onDraftChange()
        const raw = event.target.value
        draftText.current = raw
        setText(raw)
        const draft = parseAntiDpiListDraft(raw, name, numeric, min, max, maxItems, expectedCount, minimumAfter)
        if (draft === undefined) {
          invalidDraft.current = false
          setInvalid(false)
          onValidityChange(optionKey(name, prefix), true)
          pendingValue.current = ''
          onChange(undefined)
          return
        }
        const valid = draft !== null
        invalidDraft.current = !valid
        setInvalid(!valid)
        onValidityChange(optionKey(name, prefix), valid)
        if (valid) {
          const formatted = draft.join(', ')
          pendingValue.current = formatted
          onChange(draft)
        }
      }} />
    <span className="block text-xs text-muted-foreground">
      {tr(numeric ? 'antiDpiListNumbersHint' : 'antiDpiListMarkersHint')}
    </span>
    {invalid && <span role="alert" className="block text-xs text-destructive">{tr('antiDpiFieldInvalid')}</span>}
  </label>
}

function ChoiceField({ name, value, values, disabled, tr, onChange, onDraftChange }: {
  name: string; value: unknown; values: readonly string[]; disabled: boolean
  tr: Translate; onChange: (value: string | undefined) => void; onDraftChange: () => void
}) {
  return <label className="block min-w-0 space-y-1 text-sm">
    <span>{tr('antiDpiOption_' + name)}</span>
    <Select value={typeof value === 'string' && value ? value : '__none'} disabled={disabled}
      onValueChange={next => { onDraftChange(); onChange(next === '__none' ? undefined : next) }}>
      <SelectTrigger aria-label={tr('antiDpiOption_' + name)}><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="__none">{tr('antiDpiOptionDefault')}</SelectItem>
        {values.map(item => <SelectItem key={item} value={item}>{tr('antiDpiValue_' + item)}</SelectItem>)}
      </SelectContent>
    </Select>
  </label>
}

function TextField({ name, value, disabled, tr, onChange, onValidityChange, onDraftChange, prefix = '' }: {
  name: string; value: unknown; disabled: boolean; tr: Translate
  onChange: (value: string | undefined) => void
  onValidityChange: (field: string, valid: boolean) => void; onDraftChange: () => void; prefix?: string
}) {
  const current = typeof value === 'string' ? value : ''
  const invalid = !!current && name === 'host_spelling' && current.toLowerCase() !== 'host'
  useEffect(() => {
    onValidityChange(optionKey(name, prefix), !invalid)
    return () => onValidityChange(optionKey(name, prefix), true)
  }, [name, prefix, invalid, onValidityChange])
  return <label className="block min-w-0 space-y-1 text-sm">
    <span>{tr('antiDpiOption_' + name)}</span>
    <Input value={typeof value === 'string' ? value : ''} dir="ltr" disabled={disabled}
      onChange={event => {
        onDraftChange()
        const next = event.target.value
        const valid = !next || name !== 'host_spelling' || next.toLowerCase() === 'host'
        onValidityChange(optionKey(name, prefix), valid)
        onChange(next || undefined)
      }} />
    {invalid && <span role="alert" className="block text-xs text-destructive">{tr('antiDpiFieldInvalid')}</span>}
  </label>
}

function BooleanField({ name, value, disabled, tr, onChange, onDraftChange }: {
  name: string; value: unknown; disabled: boolean; tr: Translate
  onChange: (value: boolean) => void; onDraftChange: () => void
}) {
  return <label className="flex min-w-0 items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm">
    <span>{tr('antiDpiOption_' + name)}</span>
    <Switch checked={value === true} disabled={disabled} onCheckedChange={next => { onDraftChange(); onChange(next) }}
      aria-label={tr('antiDpiOption_' + name)} />
  </label>
}

function Fields({ strategy, options, strategies, disabled, tr, onChange, onValidityChange, onDraftChange,
  prefix = '' }: {
  strategy: string; options: Options; strategies: Strategy[]; disabled: boolean; tr: Translate
  onChange: (options: Options) => void
  onValidityChange: (field: string, valid: boolean) => void; onDraftChange: () => void; prefix?: string
}) {
  const set = (name: string, value: unknown) => {
    const next = { ...options }
    if (value === undefined) delete next[name]
    else next[name] = value
    onChange(next)
  }
  const listCount = (value: unknown) =>
    Array.isArray(value) ? value.length : typeof value === 'string' && value ? 1 : 0
  const number = (name: string, min: number, max: number, conflict?: string) =>
    <NumberField key={optionKey(name, prefix)} name={name} value={options[name]} min={min} max={max}
      disabled={disabled} tr={tr} prefix={prefix} onValidityChange={onValidityChange} onDraftChange={onDraftChange}
      onChange={value => {
        if (conflict && value !== undefined) {
          const next = { ...options, [name]: value }
          delete next[conflict]
          onChange(next)
        } else set(name, value)
      }} />
  const list = (name: string, numeric: boolean, min: number, max: number, maxItems = 8,
    conflict?: string, expectedCount?: number, minimumAfter?: number) =>
    <ListField key={optionKey(name, prefix)} name={name} value={options[name]} numeric={numeric}
      min={min} max={max} maxItems={maxItems} disabled={disabled} tr={tr} prefix={prefix}
      expectedCount={expectedCount} minimumAfter={minimumAfter}
      onValidityChange={onValidityChange} onDraftChange={onDraftChange} onChange={value => {
        if (conflict && value !== undefined) {
          const next = { ...options, [name]: value }
          delete next[conflict]
          onChange(next)
        } else set(name, value)
      }} />
  const choice = (name: string, values: readonly string[]) =>
    <ChoiceField key={optionKey(name, prefix)} name={name} value={options[name]} values={values}
      disabled={disabled} tr={tr} onDraftChange={onDraftChange} onChange={value => set(name, value)} />
  const text = (name: string) =>
    <TextField key={optionKey(name, prefix)} name={name} value={options[name]} disabled={disabled}
      tr={tr} prefix={prefix} onValidityChange={onValidityChange} onDraftChange={onDraftChange}
      onChange={value => set(name, value)} />
  const toggle = (name: string, conflict?: string) =>
    <BooleanField key={optionKey(name, prefix)} name={name} value={options[name]}
      disabled={disabled} tr={tr} onDraftChange={onDraftChange} onChange={value => {
        const next = { ...options, [name]: value }
        if (value && conflict) delete next[conflict]
        onChange(next)
      }} />
  const grid = (items: ReactNode[]) =>
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">{items}</div>

  switch (strategy) {
    case 'tls_client_hello_coalesce':
      return <p className="text-xs text-muted-foreground">{tr('antiDpiNoParameters')}</p>
    case 'tls_record_split':
      return grid([
        <ListField key="record_split_offsets" name="record_split_offsets" value={options.record_split_offsets}
          numeric min={1} max={16383} maxItems={Math.max(0, 8 - listCount(options.sni_split))}
          disabled={disabled} tr={tr} prefix={prefix} onDraftChange={onDraftChange}
          onValidityChange={onValidityChange} onChange={value => {
            const next = { ...options }
            if (value !== undefined) delete next.client_hello_chunk_bytes
            if (value === undefined) delete next.record_split_offsets
            else next.record_split_offsets = value
            onChange(next)
          }} />,
        <ListField key="sni_split" name="sni_split" value={options.sni_split}
          numeric={false} min={1} max={63} maxItems={Math.max(0, 8 - listCount(options.record_split_offsets))}
          disabled={disabled} tr={tr} prefix={prefix} onDraftChange={onDraftChange}
          onValidityChange={onValidityChange} onChange={value => {
            const next = { ...options }
            if (value !== undefined) delete next.client_hello_chunk_bytes
            if (value === undefined) delete next.sni_split
            else next.sni_split = value
            onChange(next)
          }} />,
        <NumberField key="client_hello_chunk_bytes" name="client_hello_chunk_bytes"
          value={options.client_hello_chunk_bytes} min={1} max={16383} disabled={disabled} tr={tr}
          prefix={prefix} onValidityChange={onValidityChange} onDraftChange={onDraftChange} onChange={value => {
            const next = { ...options }
            if (value !== undefined) {
              delete next.record_split_offsets
              delete next.sni_split
              next.client_hello_chunk_bytes = value
            } else delete next.client_hello_chunk_bytes
            onChange(next)
          }} />,
        choice('record_version', ['tls10', 'tls12']),
      ])
    case 'tls_client_hello_record_version':
      return choice('record_version', ['tls10', 'tls12'])
    case 'tcp_write_split':
      return grid([
        number('first_write_bytes', 1, 65535),
        list('additional_write_boundaries', true, 1, 65535, 7, undefined, undefined,
          typeof options.first_write_bytes === 'number' ? options.first_write_bytes : 32),
        number('inter_write_delay_ms', 0, 100, 'inter_write_delays_ms'),
        list('inter_write_delays_ms', true, 0, 100, 8, 'inter_write_delay_ms'),
      ])
    case 'tcp_hostname_split':
      return grid([
        list('points', false, 1, 63,
          Math.max(0, 8 - listCount(options.write_offsets))),
        list('write_offsets', true, 1, 65535,
          Math.max(0, 8 - (options.points === undefined ? 1 : listCount(options.points)))),
        number('inter_write_delay_ms', 0, 100, 'inter_write_delays_ms'),
        list('inter_write_delays_ms', true, 0, 100, 8, 'inter_write_delay_ms'),
      ])
    case 'tcp_client_hello_chunk':
      return grid([number('chunk_bytes', 1, 65535),
        number('inter_write_delay_ms', 0, 100, 'inter_write_delays_ms'),
        list('inter_write_delays_ms', true, 0, 100, 8, 'inter_write_delay_ms')])
    case 'http_host_case':
      return <div className="space-y-3">
        {grid([text('host_spelling'), number('host_padding_bytes', 1, 2048)])}
        <div className="grid min-w-0 gap-2 sm:grid-cols-2">
          {toggle('mix_domain_case')}
          {toggle('trim_host_ows', 'move_host_space_to_user_agent')}
          {toggle('move_host_space_to_user_agent', 'trim_host_ows')}
          {toggle('host_trailing_dot')}
          {toggle('host_trailing_tab')}
        </div>
      </div>
    case 'quic_initial_reorder':
      return grid([number('hold_ms', 1, 100), number('max_initial_datagrams', 2, 4),
        list('initial_order', true, 1, 4, 4, undefined,
          typeof options.max_initial_datagrams === 'number' ? options.max_initial_datagrams : 2), number('inter_send_delay_ms', 1, 50)])
    case 'quic_initial_repeat':
    case 'udp_initial_repeat':
      return grid([number('max_initial_datagrams', 1, 4), number('repeat_window_ms', 1, 300),
        number('repeat_copies', 1, 2), number('repeat_delay_ms', 1, 100),
        number('max_repeat_payload_bytes', 1, 32768), number('repeat_hop_limit', 1, 255)])
    case 'dtls_client_hello_repeat':
      return <div className="space-y-3">
        {grid([number('max_initial_datagrams', 1, 4), number('repeat_window_ms', 1, 300),
          number('repeat_copies', 1, 2), number('repeat_delay_ms', 1, 100),
          number('max_repeat_payload_bytes', 1, 32768), number('repeat_hop_limit', 1, 255)])}
        {toggle('repeat_after_cookie')}
      </div>
    case 'discord_discovery_repeat':
    case 'stun_binding_repeat':
    case 'wireguard_initiation_repeat':
      return grid([number('repeat_copies', 1, 2), number('repeat_delay_ms', 1, 100),
        number('repeat_window_ms', 1, 300), number('max_repeat_payload_bytes', 1, 32768),
        number('repeat_hop_limit', 1, 255)])
    case 'tcp_pipeline': {
      const prepare = options.prepare && typeof options.prepare === 'object'
        ? options.prepare as Options : {}
      const prepareStrategy = typeof prepare.strategy === 'string' ? prepare.strategy : 'tls_record_split'
      const writeStrategy = WRITE.find(name => options[name] && typeof options[name] === 'object') ?? ''
      const nested = (value: unknown): Options => value && typeof value === 'object' && !Array.isArray(value)
        ? value as Options : {}
      const prepareDefinition = strategies.find(item => item.id === prepareStrategy)
      const writeDefinition = strategies.find(item => item.id === writeStrategy)
      return <div className="space-y-4">
        <section className="min-w-0 space-y-3 rounded-md border p-3">
          <h4 className="text-sm font-medium">{tr('antiDpiPipelinePrepare')}</h4>
          <ChoiceField name="prepare" value={prepareStrategy} values={PREPARE} disabled={disabled}
            tr={tr} onDraftChange={onDraftChange} onChange={value => {
              const definition = strategies.find(item => item.id === value)
              if (value && definition) set('prepare', { strategy: value, ...definition.defaults })
            }} />
          {prepareDefinition && <Fields strategy={prepareStrategy}
            options={Object.fromEntries(Object.entries(prepare).filter(([key]) => key !== 'strategy'))}
            strategies={strategies} disabled={disabled} tr={tr} prefix="prepare" onDraftChange={onDraftChange}
            onValidityChange={onValidityChange}
            onChange={value => set('prepare', { strategy: prepareStrategy, ...value })} />}
        </section>
        <section className="min-w-0 space-y-3 rounded-md border p-3">
          <h4 className="text-sm font-medium">{tr('antiDpiPipelineWrite')}</h4>
          <ChoiceField name="write_step" value={writeStrategy} values={WRITE} disabled={disabled}
            tr={tr} onDraftChange={onDraftChange} onChange={value => {
              const next = { ...options }
              WRITE.forEach(name => delete next[name])
              if (value) {
                const definition = strategies.find(item => item.id === value)
                next[value] = definition ? definition.defaults : {}
              }
              onChange(next)
            }} />
          {writeDefinition && <Fields strategy={writeStrategy} options={nested(options[writeStrategy])}
            strategies={strategies} disabled={disabled} tr={tr} prefix={writeStrategy} onDraftChange={onDraftChange}
            onValidityChange={onValidityChange} onChange={value => set(writeStrategy, value)} />}
        </section>
      </div>
    }
    default:
      return null
  }
}

export function BlazeCoreAntiDpiProfileOptions({ strategy, options, strategies, disabled, tr, onChange,
  onValidityChange, onDraftChange }: {
  strategy: string; options: Options; strategies: Strategy[]; disabled: boolean; tr: Translate
  onChange: (options: Options) => void
  onValidityChange: (field: string, valid: boolean) => void
  onDraftChange: () => void
}) {
  return <Fields strategy={strategy} options={options} strategies={strategies} disabled={disabled}
    tr={tr} onChange={onChange} onValidityChange={onValidityChange} onDraftChange={onDraftChange} />
}
