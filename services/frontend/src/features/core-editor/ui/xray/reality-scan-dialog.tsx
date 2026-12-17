import { FormEvent, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, CircleCheck, CircleHelp, CircleX, Loader2, ScanSearch, X } from 'lucide-react'
import { Alert, AlertDescription } from '@/shared/ui/alert'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { Separator } from '@/shared/ui/separator'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { RealityScanResult, scanRealityTarget } from '@/shared/api/generated'
import dayjs from '@/shared/lib/dayjs'
import { dateUtils } from '@/shared/lib/dateFormatter'
import { cn } from '@/shared/lib/utils'

interface RealityScanDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTarget?: string
}

const MAX_TARGETS = 25
const SCAN_CONCURRENCY = 5

type RowStatus = 'pending' | 'scanning' | 'done' | 'error'

interface ScanRow {
  target: string
  status: RowStatus
  result?: RealityScanResult
  error?: string
}

function splitTokens(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map(part => part.trim())
    .filter(Boolean)
}

async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++]
      await worker(item)
    }
  })
  await Promise.all(workers)
}

const getErrorMessage = (error: unknown, fallback: string) => {
  if (!error || typeof error !== 'object') return fallback
  const maybeError = error as { data?: { detail?: unknown }; message?: string }
  const detail = maybeError.data?.detail
  if (typeof detail === 'string' && detail) return detail
  if (Array.isArray(detail)) {
    const joined = detail
      .map(item => (item && typeof item === 'object' && 'msg' in item ? String((item as { msg?: unknown }).msg ?? '') : String(item)))
      .filter(Boolean)
      .join('; ')
    if (joined) return joined
  }
  return maybeError.message || fallback
}

type TriState = boolean | null | undefined

function CheckRow({ status, label, detail }: { status: TriState; label: string; detail?: string }) {
  const icon =
    status === true ? (
      <CircleCheck className="h-4 w-4 shrink-0 text-green-500" />
    ) : status === false ? (
      <CircleX className="text-destructive h-4 w-4 shrink-0" />
    ) : (
      <CircleHelp className="text-muted-foreground h-4 w-4 shrink-0" />
    )
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        {icon}
        <span className="min-w-0 truncate text-sm">{label}</span>
      </div>
      {detail ? (
        <span className="text-muted-foreground shrink-0 font-mono text-xs" dir="ltr">
          {detail}
        </span>
      ) : null}
    </div>
  )
}

function MiniBadge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={cn('rounded px-1.5 py-0.5 font-mono text-[10px] font-medium', ok ? 'bg-green-500/10 text-green-500' : 'bg-destructive/10 text-destructive')} dir="ltr">
      {label}
    </span>
  )
}

function RowStatusIcon({ row }: { row: ScanRow }) {
  if (row.status === 'scanning') return <Loader2 className="text-muted-foreground h-4 w-4 shrink-0 animate-spin" />
  if (row.status === 'pending') return <CircleHelp className="text-muted-foreground/40 h-4 w-4 shrink-0" />
  if (row.status === 'error') return <CircleX className="text-destructive h-4 w-4 shrink-0" />
  return row.result?.feasible ? <CircleCheck className="h-4 w-4 shrink-0 text-green-500" /> : <CircleX className="text-destructive h-4 w-4 shrink-0" />
}

type ScanResultProps = { result: RealityScanResult }

function ResultBanner({ result }: ScanResultProps) {
  const { t } = useTranslation()
  return (
      <div
        className={cn(
          'flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between',
          result.feasible ? 'border-green-500/30 bg-green-500/10' : 'border-destructive/30 bg-destructive/10',
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          {result.feasible ? <CircleCheck className="h-5 w-5 shrink-0 text-green-500" /> : <CircleX className="text-destructive h-5 w-5 shrink-0" />}
          <span className="text-sm font-semibold">
            {result.feasible
              ? t('coreEditor.realityScan.feasible', { defaultValue: 'Suitable Reality target' })
              : t('coreEditor.realityScan.notFeasible', { defaultValue: 'Not a suitable Reality target' })}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-muted-foreground truncate font-mono text-xs" dir="ltr">
            {result.host}
            {result.ip ? ` (${result.ip})` : ''}:{result.port}
          </span>
          {result.latency_ms !== null ? (
            <Badge dir="ltr" variant="outline" className="shrink-0 font-mono text-xs">
              {result.latency_ms} ms
            </Badge>
          ) : null}
        </div>
      </div>
  )
}

function ResultTargetNotes({ result }: ScanResultProps) {
  const { t } = useTranslation()
  return <>
      {result.sni ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">{t('coreEditor.realityScan.sniLabel', { defaultValue: 'SNI' })}:</span>
          <span className="text-foreground font-mono break-all" dir="ltr">
            {result.sni}
          </span>
          {result.sni_discovered ? (
            <Badge variant="outline" className="text-[10px]">
              {t('coreEditor.realityScan.sniDiscovered', { defaultValue: 'discovered from IP' })}
            </Badge>
          ) : null}
        </div>
      ) : null}

      {result.reason ? (
        <Alert>
          <AlertDescription dir="ltr" className="font-mono text-xs">
            {result.reason}
          </AlertDescription>
        </Alert>
      ) : null}
  </>
}

function ResultProtocolChecks({ result }: ScanResultProps) {
  const { t } = useTranslation()
  const keyExchangeDetail =
    result.curve ??
    (result.x25519 === null ? t('coreEditor.realityScan.unknown', { defaultValue: 'Unknown' }) : result.x25519 ? 'X25519' : t('coreEditor.realityScan.other', { defaultValue: 'Other' }))
  return (
      <div className="divide-border rounded-md border px-3">
        <CheckRow status={result.tls13} label={t('coreEditor.realityScan.tls13', { defaultValue: 'TLS 1.3' })} detail={result.tls_version ? `TLS ${result.tls_version}` : undefined} />
        <Separator />
        <CheckRow status={result.h2} label={t('coreEditor.realityScan.h2', { defaultValue: 'HTTP/2 (ALPN)' })} detail={result.alpn ?? undefined} />
        <Separator />
        <CheckRow status={result.x25519} label={t('coreEditor.realityScan.keyExchange', { defaultValue: 'X25519 key exchange' })} detail={keyExchangeDetail ?? undefined} />
        <Separator />
        <CheckRow
          status={result.post_quantum}
          label={t('coreEditor.realityScan.postQuantum', { defaultValue: 'Post-quantum (X25519MLKEM768)' })}
          detail={
            result.post_quantum === null
              ? t('coreEditor.realityScan.unknown', { defaultValue: 'Unknown' })
              : result.post_quantum
                ? t('coreEditor.realityScan.supported', { defaultValue: 'Supported' })
                : t('coreEditor.realityScan.notAdvertised', { defaultValue: 'Not offered' })
          }
        />
        <Separator />
        <CheckRow
          status={result.h3}
          label={t('coreEditor.realityScan.h3', { defaultValue: 'HTTP/3 (advertised)' })}
          detail={result.h3 ? t('coreEditor.realityScan.advertised', { defaultValue: 'Alt-Svc' }) : t('coreEditor.realityScan.notAdvertised', { defaultValue: 'Not advertised' })}
        />
        <Separator />
        <CheckRow status={result.cert_valid} label={t('coreEditor.realityScan.certificate', { defaultValue: 'Valid certificate' })} detail={result.cert_issuer ?? undefined} />
      </div>
  )
}

function ResultCertificate({ result }: ScanResultProps) {
  const { t } = useTranslation()
  const formatExpiry = (iso: string | null) => {
    if (!iso) return null
    const d = dayjs(iso)
    if (!d.isValid()) return iso
    return `${d.fromNow()} (${dateUtils.formatDate(d.unix())})`
  }
  return <>
      <div className="text-muted-foreground grid gap-2 text-xs sm:grid-cols-2">
        {result.cert_subject ? (
          <div className="min-w-0">
            <span>{t('coreEditor.realityScan.subject', { defaultValue: 'Subject' })}: </span>
            <span className="text-foreground break-all" dir="ltr">
              {result.cert_subject}
            </span>
          </div>
        ) : null}
        {result.not_after ? (
          <div className="min-w-0">
            <span>{t('coreEditor.realityScan.expires', { defaultValue: 'Expires' })}: </span>
            <span className="text-foreground" dir="ltr">
              {formatExpiry(result.not_after)}
            </span>
          </div>
        ) : null}
      </div>

      {result.server_names?.length ? (
        <div className="space-y-2">
          <div className="text-muted-foreground text-xs font-medium">{t('coreEditor.realityScan.serverNames', { defaultValue: 'Certificate server names (valid SNIs)' })}</div>
          <div className="flex flex-wrap gap-1.5">
            {result.server_names.map(name => (
              <Badge key={name} dir="ltr" variant="secondary" className="font-mono text-xs">
                {name}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}
  </>
}

function ScanResultDetail({ result }: ScanResultProps) {
  return (
    <div className="space-y-4">
      <ResultBanner result={result} />
      <ResultTargetNotes result={result} />
      <ResultProtocolChecks result={result} />
      <ResultCertificate result={result} />
    </div>
  )
}

function RowSummary({ row }: { row: ScanRow }) {
  const { t } = useTranslation()
  if (row.status === 'scanning') return <span className="text-muted-foreground shrink-0 text-xs">{t('coreEditor.realityScan.scanningShort', { defaultValue: 'Scanning' })}</span>
  if (row.status === 'error') return <span className="text-destructive shrink-0 text-xs">{t('coreEditor.realityScan.scanFailed', { defaultValue: 'Failed' })}</span>
  if (row.status !== 'done' || !row.result) return null
  return (
          <span className="hidden shrink-0 items-center gap-1.5 sm:flex">
            <MiniBadge ok={row.result.tls13} label="TLS 1.3" />
            <MiniBadge ok={row.result.h2} label="H2" />
            {row.result.latency_ms !== null ? (
              <Badge dir="ltr" variant="outline" className="font-mono text-[10px]">
                {row.result.latency_ms} ms
              </Badge>
            ) : null}
          </span>
  )
}

function ScanItemError({ message }: { message?: string }) {
  return (
    <Alert variant="destructive">
      <AlertDescription dir="ltr" className="font-mono text-xs">{message}</AlertDescription>
    </Alert>
  )
}

function ExpandedScanRow({ row }: { row: ScanRow }) {
  if (row.status === 'done' && row.result) return <div className="border-t p-3"><ScanResultDetail result={row.result} /></div>
  if (row.status === 'error') return <div className="border-t p-3"><ScanItemError message={row.error} /></div>
  return null
}

function ScanRowItem({ row, expanded, onToggle }: { row: ScanRow; expanded: boolean; onToggle: () => void }) {
  const canExpand = row.status === 'done' || row.status === 'error'
  return (
    <div className="overflow-hidden rounded-md border">
      <button type="button" onClick={canExpand ? onToggle : undefined} className={cn('flex w-full items-center gap-2 px-3 py-2 text-left', canExpand ? 'hover:bg-muted/50' : 'cursor-default')}>
        <RowStatusIcon row={row} />
        <span className="min-w-0 flex-1 truncate font-mono text-sm" dir="ltr">
          {row.target}
        </span>
        <RowSummary row={row} />
        {canExpand ? <ChevronDown className={cn('text-muted-foreground h-4 w-4 shrink-0 transition-transform', expanded && 'rotate-180')} /> : <span className="w-4 shrink-0" />}
      </button>
      {expanded && <ExpandedScanRow row={row} />}
    </div>
  )
}

function TargetsInput({ value, onChange, disabled, max }: { value: string[]; onChange: (next: string[]) => void; disabled?: boolean; max: number }) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const addTokens = (raw: string) => {
    const next = [...value]
    for (const part of splitTokens(raw)) {
      if (next.length >= max) break
      if (!next.includes(part)) next.push(part)
    }
    if (next.length !== value.length) onChange(next)
  }

  const commitDraft = () => {
    if (!draft.trim()) return
    addTokens(draft)
    setDraft('')
  }

  return (
    <div
      className={cn(
        'border-input focus-within:ring-ring flex min-h-10 w-full flex-wrap items-center gap-1.5 rounded-md border bg-transparent px-2 py-1.5 text-sm focus-within:ring-1',
        disabled && 'pointer-events-none opacity-50',
      )}
      dir="ltr"
      onMouseDown={event => {
        if (event.target === event.currentTarget) inputRef.current?.focus()
      }}
    >
      {value.map(tag => (
        <Badge key={tag} variant="secondary" className="max-w-full gap-1 py-0.5 pr-1 pl-2 font-mono text-[11px] font-normal">
          <span className="truncate">{tag}</span>
          <button
            type="button"
            disabled={disabled}
            className="hover:bg-muted-foreground/20 inline-flex shrink-0 rounded p-0.5"
            onClick={() => onChange(value.filter(item => item !== tag))}
            aria-label={t('coreEditor.realityScan.removeTarget', { defaultValue: 'Remove {{tag}}', tag })}
          >
            <X className="h-3 w-3" />
          </button>
        </Badge>
      ))}
      <input
        ref={inputRef}
        className="placeholder:text-muted-foreground min-w-[8rem] flex-1 bg-transparent outline-none"
        value={draft}
        disabled={disabled}
        dir="ltr"
        autoComplete="off"
        spellCheck={false}
        placeholder={value.length ? '' : 'www.microsoft.com:443, apple.com, cloudflare.com'}
        onChange={event => {
          const raw = event.target.value
          if (/[\s,]/.test(raw)) {
            addTokens(raw)
            setDraft('')
          } else {
            setDraft(raw)
          }
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commitDraft()
          } else if (event.key === 'Backspace' && draft === '' && value.length) {
            onChange(value.slice(0, -1))
          }
        }}
        onPaste={event => {
          const text = event.clipboardData.getData('text')
          if (/[\s,\n]/.test(text)) {
            event.preventDefault()
            addTokens(text)
          }
        }}
        onBlur={commitDraft}
      />
    </div>
  )
}


function useScanState() {
  const [targets, setTargets] = useState<string[]>([])
  const [timeoutInput, setTimeoutInput] = useState('10')
  const [rows, setRows] = useState<ScanRow[]>([])
  const [expanded, setExpanded] = useState<string | null>(null)
  const [feasibleOnly, setFeasibleOnly] = useState(false)
  const [isScanning, setIsScanning] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  return {
    targets, setTargets, timeoutInput, setTimeoutInput, rows, setRows, expanded, setExpanded,
    feasibleOnly, setFeasibleOnly, isScanning, setIsScanning, abortRef,
  }
}

type ScanState = ReturnType<typeof useScanState>
type Text = ReturnType<typeof useTranslation>['t']

function stopScan({ abortRef, setIsScanning }: ScanState) {
  abortRef.current?.abort()
  abortRef.current = null
  setIsScanning(false)
}

function useScanReset({ open, initialTarget }: RealityScanDialogProps, state: ScanState) {
  const { abortRef, setIsScanning, setTargets, setRows, setExpanded, setFeasibleOnly } = state
  useEffect(() => {
    abortRef.current?.abort()
    abortRef.current = null
    if (open) {
      setTargets(initialTarget?.trim() ? [initialTarget.trim()] : [])
      setRows([])
      setExpanded(null)
      setFeasibleOnly(false)
    }
    setIsScanning(false)
  }, [open, initialTarget, abortRef, setTargets, setRows, setExpanded, setFeasibleOnly, setIsScanning])
  useEffect(() => () => abortRef.current?.abort(), [abortRef])
}

function updateScanRow(state: ScanState, signal: AbortSignal, target: string, patch: Partial<ScanRow>) {
  if (!signal.aborted) state.setRows(prev => prev.map(row => row.target === target ? { ...row, ...patch } : row))
}

async function observeTarget(state: ScanState, signal: AbortSignal, target: string, timeout: number | undefined, t: Text) {
  if (signal.aborted) return
  updateScanRow(state, signal, target, { status: 'scanning' })
  try {
    const result = await scanRealityTarget({ target, timeout }, { signal })
    updateScanRow(state, signal, target, { status: 'done', result })
  } catch (error) {
    if (signal.aborted) return
    const fallback = t('coreEditor.realityScan.errorDescription', { defaultValue: 'Unable to scan this target.' })
    updateScanRow(state, signal, target, { status: 'error', error: getErrorMessage(error, fallback) })
  }
}

function startScan(state: ScanState) {
  const { abortRef, targets, timeoutInput, setExpanded, setFeasibleOnly, setRows, setIsScanning } = state
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const parsedTimeout = Number(timeoutInput)
    const timeout = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : undefined
    setExpanded(targets.length === 1 ? targets[0] : null)
    setFeasibleOnly(false)
    setRows(targets.map(target => ({ target, status: 'pending' as RowStatus })))
    setIsScanning(true)
  return { controller, timeout }
}

async function runScan(state: ScanState, t: Text) {
  if (!state.targets.length) return
  const { controller, timeout } = startScan(state)
  try {
    await runPool(state.targets, SCAN_CONCURRENCY, target => observeTarget(state, controller.signal, target, timeout, t))
  } finally {
    if (state.abortRef.current === controller) {
      state.abortRef.current = null
      state.setIsScanning(false)
    }
  }
}

type ScanPart = { state: ScanState; t: Text }
function ScanFooter({ state, t }: ScanPart) {
  const { targets, isScanning } = state
  const canScan = targets.length > 0 && !isScanning
  if (isScanning) return (
          <Button
            type="button"
            variant="outline"
            onClick={() => stopScan(state)}
          >
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{t('coreEditor.realityScan.stop', { defaultValue: 'Stop' })}</span>
          </Button>
  )
  return (
          <Button type="submit" form="reality-scan-form" disabled={!canScan}>
            <ScanSearch className="h-4 w-4" />
            <span>
              {t('coreEditor.realityScan.scan', { defaultValue: 'Scan' })}
              {targets.length > 1 ? ` (${targets.length})` : ''}
            </span>
          </Button>
  )
}

function ScanInputFields({ state, t }: ScanPart) {
  const { targets, setTargets, isScanning, timeoutInput, setTimeoutInput } = state
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void runScan(state, t)
  }
  return (
        <form id="reality-scan-form" onSubmit={handleSubmit} className="grid items-start gap-4 sm:grid-cols-[minmax(0,1fr)_140px]">
          <div className="flex min-w-0 flex-col gap-2">
            <Label>{t('coreEditor.realityScan.targets', { defaultValue: 'Targets' })}</Label>
            <TargetsInput value={targets} onChange={setTargets} disabled={isScanning} max={MAX_TARGETS} />
            {targets.length >= MAX_TARGETS ? (
              <p className="text-muted-foreground text-xs">{t('coreEditor.realityScan.maxTargets', { defaultValue: 'Up to {{max}} targets can be scanned.', max: MAX_TARGETS })}</p>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <Label>{t('coreEditor.realityScan.timeout', { defaultValue: 'Timeout (s)' })}</Label>
            <Input className="h-10" value={timeoutInput} onChange={event => setTimeoutInput(event.target.value)} inputMode="numeric" type="number" min={1} max={20} disabled={isScanning} dir="ltr" />
          </div>
        </form>
  )
}

function SingleScanResult({ row, t }: { row: ScanRow; t: Text }) {
  if (row.status === 'done' && row.result) return <ScanResultDetail result={row.result} />
  if (row.status === 'error') return <ScanItemError message={row.error} />
  return (
              <div className="flex min-h-48 items-center justify-center rounded-md border border-dashed">
                <div className="text-muted-foreground flex items-center gap-2 text-sm">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t('coreEditor.realityScan.loading', { defaultValue: 'Scanning target...' })}
                </div>
              </div>
  )
}

function MultipleScanResults({ state, t }: ScanPart) {
  const { rows, feasibleOnly, expanded, setExpanded, setFeasibleOnly, isScanning } = state
  const feasibleCount = rows.filter(row => row.status === 'done' && row.result?.feasible).length
  const displayedRows = feasibleOnly ? rows.filter(row => row.status === 'done' && row.result?.feasible) : rows
  return (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground text-sm">
                  {t('coreEditor.realityScan.summary', { defaultValue: '{{feasible}} / {{total}} suitable', feasible: feasibleCount, total: rows.length })}
                  {isScanning ? <Loader2 className="ml-2 inline h-3.5 w-3.5 animate-spin align-[-2px]" /> : null}
                </span>
                <Button type="button" size="sm" variant={feasibleOnly ? 'default' : 'outline'} className="h-7 text-xs" onClick={() => setFeasibleOnly(value => !value)} disabled={!feasibleCount}>
                  {t('coreEditor.realityScan.suitableOnly', { defaultValue: 'Suitable only' })}
                </Button>
              </div>
              <div className="space-y-1.5">
                {displayedRows.map(row => (
                  <ScanRowItem key={row.target} row={row} expanded={expanded === row.target} onToggle={() => setExpanded(prev => (prev === row.target ? null : row.target))} />
                ))}
              </div>
            </div>
  )
}

function ScanResults({ state, t }: ScanPart) {
  const { rows } = state
  if (rows.length === 0) return (
            <div className="text-muted-foreground flex min-h-48 items-center justify-center rounded-md border border-dashed px-4 text-center text-sm">
              {t('coreEditor.realityScan.empty', { defaultValue: 'Enter one or more targets and run the scan.' })}
            </div>
  )
  if (rows.length === 1) return <SingleScanResult row={rows[0]} t={t} />
  return <MultipleScanResults state={state} t={t} />
}

export function RealityScanDialog(props: RealityScanDialogProps) {
  const { open, onOpenChange } = props
  const { t } = useTranslation()
  const state = useScanState()
  useScanReset(props, state)
  return (
    <CoreEditorFormDialog
      isDialogOpen={open}
      onOpenChange={onOpenChange}
      title={t('coreEditor.realityScan.title', { defaultValue: 'Scan Reality target' })}
      leadingIcon={<ScanSearch className="h-5 w-5 shrink-0" />}
      size="lg"
      inlinePersistValidation={false}
      footerExtra={<ScanFooter state={state} t={t} />}
    >
      <div className="space-y-4">
        <p className="text-muted-foreground text-sm">{t('coreEditor.realityScan.description', { defaultValue: 'Probe one or more targets to check they work as REALITY decoys. REALITY needs HTTP/2 and TLS 1.3.' })}</p>
        <ScanInputFields state={state} t={t} />
        <div><ScanResults state={state} t={t} /></div>
      </div>
    </CoreEditorFormDialog>
  )
}
