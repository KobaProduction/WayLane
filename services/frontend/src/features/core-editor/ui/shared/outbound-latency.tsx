import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Gauge, LoaderCircle } from 'lucide-react'
import { mergeNodes, useNodePresence, useServerAssignments, type NodeRegistration } from '@/entities/node'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { testOutbounds } from '../../api/outbound-latency'
import { latencyTargets, type Measurement } from '../../model/outbound-latency'
import { CoreEditorFormDialog } from './core-editor-form-dialog'
import { CoreEditorSelect } from './core-editor-select'

const key = 'coreEditor.outbound.latency.'
type Selection = { tags: string[]; single: boolean }
type Target = ReturnType<typeof latencyTargets>[number]

function useLatencyTargets(configId: string, revision?: number) {
  const [nodes, setNodes] = useState<NodeRegistration[]>([])
  const apply = useCallback((incoming: NodeRegistration[], snapshot: boolean) =>
    setNodes(previous => mergeNodes(previous, incoming, snapshot)), [])
  const { observations } = useNodePresence(!!configId, apply)
  const assignments = useServerAssignments(!!configId, 'presence')
  const targets = latencyTargets(nodes, observations ?? [], assignments.data ?? new Map(), configId, revision)
  return { targets, loading: !!configId && (assignments.isLoading || !observations), error: assignments.isError }
}

function useMeasurementState(node: string | undefined) {
  const [rows, setRows] = useState<Measurement[]>([])
  const [running, setRunning] = useState(false)
  const [failed, setFailed] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(() => {
    setRows([])
    setFailed(false)
    setRunning(false)
    return () => { active.current?.abort(); active.current = null }
  }, [node])
  return { rows, setRows, running, setRunning, failed, setFailed, active }
}

function useMeasurement(target: Target | undefined, tags: string[]) {
  const { rows, setRows, running, setRunning, failed, setFailed, active } = useMeasurementState(target?.value)
  async function run(timeout: number) {
    if (!target?.supported || active.current) return
    const controller = new AbortController()
    active.current = controller
    setRunning(true)
    setRows([])
    setFailed(false)
    try {
      await testOutbounds(target.row, tags, timeout, controller.signal, setRows)
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      if (active.current === controller) { active.current = null; setRunning(false) }
    }
  }
  return { rows, running, failed, run }
}

function Results({ rows }: { rows: Measurement[] }) {
  const { t } = useTranslation()
  const delays = rows.flatMap(row => row.delay_ms == null ? [] : [row.delay_ms])
  const average = Math.round(delays.reduce((sum, delay) => sum + delay, 0) / delays.length)
  return <div className="space-y-2 text-sm" aria-live="polite">
    {rows.length > 1 && <div className="flex flex-wrap justify-between gap-2 text-muted-foreground">
      <span>{t(key + 'alive')} {delays.length}/{rows.length}</span>
      {!!delays.length && <span>{t(key + 'average')} {t(key + 'ms', { count: average })}</span>}
    </div>}
    <ul className="divide-y">{rows.map(row =>
      <li key={row.tag} className="flex items-center justify-between gap-3 py-2">
        <bdi className="break-all font-medium">{row.tag}</bdi>
        <span className={row.delay_ms == null ? 'text-destructive' : 'shrink-0 tabular-nums'}>
          {row.delay_ms == null ? t(key + 'unreachable') : t(key + 'ms', { count: row.delay_ms })}
        </span>
      </li>)}</ul>
  </div>
}

function targetHint(configId: string, state: ReturnType<typeof useLatencyTargets>, target?: Target) {
  if (!configId) return 'saveCoreFirst'
  if (state.error) return 'errorDescription'
  if (state.loading) return null
  if (!state.targets.length) return 'noActiveRevision'
  return target && !target.supported ? 'updateNode' : null
}

function MeasureButton({ single, running, disabled, measure }: {
  single: boolean; running: boolean; disabled: boolean; measure: () => void
}) {
  const { t } = useTranslation()
  return <Button type="button" disabled={disabled || running} onClick={measure}>
    {running && <LoaderCircle className="size-4 animate-spin" />}
    {t(key + (single ? 'test' : 'testAll'))}
  </Button>
}

function LatencyDialog({ configId, revision, selection, close }: {
  configId: string; revision?: number; selection: Selection; close: () => void
}) {
  const { t } = useTranslation()
  const [node, setNode] = useState('')
  const [timeout, setTimeout] = useState('5')
  const state = useLatencyTargets(configId, revision)
  const { targets, loading } = state
  const target = node ? targets.find(item => item.value === node) : targets.find(item => item.supported) ?? targets[0]
  const { rows, running, failed, run } = useMeasurement(target, selection.tags)
  const valid = Number.isInteger(+timeout) && +timeout >= 1 && +timeout <= 15
  const hint = targetHint(configId, state, target)
  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open) close() }} size="md"
    title={t(key + 'menu')} leadingIcon={<Gauge className="size-5" />} inlinePersistValidation={false}
    description={selection.single ? selection.tags[0] : t(key + 'allOutbounds')} showDescription
    footerExtra={<MeasureButton single={selection.single} running={running} disabled={!valid || !target?.supported}
      measure={() => void run(+timeout)} />}>
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
      <CoreEditorSelect label={t(key + 'node')} options={targets} value={target?.value}
        disabled={running || !targets.length} onValueChange={setNode}
        placeholder={loading ? t('loading') : t(key + 'selectNode')} />
      <label className="space-y-1.5 text-sm">{t(key + 'seconds')}
        <Input type="number" min={1} max={15} value={timeout} aria-invalid={!valid} disabled={running}
          onChange={event => setTimeout(event.target.value)} />
      </label>
    </div>
    {hint && <p role="status" className="text-sm text-muted-foreground">{t(key + hint)}</p>}
    {running && <p role="status" className="text-sm">{t(key + (selection.single ? 'loading' : 'loadingAll'))}</p>}
    {failed && <p role="alert" className="text-sm text-destructive">{t(key + 'errorDescription')}</p>}
    {!!rows.length && <Results rows={rows} />}
  </CoreEditorFormDialog>
}

export function useOutboundLatency(id: number | string | null, tags: string[], revision?: number) {
  const { t } = useTranslation()
  const [selection, setSelection] = useState<Selection | null>(null)
  const label = t(key + 'menu')
  const unique = [...new Set(tags.filter(tag => tag.trim()))]
  const single = (tag: string) => setSelection({ tags: [tag], single: true })
  return {
    single,
    action: (tag: string) => ({ key: 'latency-test', label, icon: <Gauge className="size-4" />,
      disabled: !tag.trim(), onSelect: () => single(tag) }),
    button: <Button type="button" variant="outline" size="sm" disabled={!unique.length} aria-label={label}
      onClick={() => setSelection({ tags: unique, single: false })}>
      <Gauge className="size-4" /><span className="hidden sm:inline">{label}</span>
    </Button>,
    dialog: selection && <LatencyDialog configId={id ? String(id) : ''} revision={revision}
      selection={selection} close={() => setSelection(null)} />,
  }
}
