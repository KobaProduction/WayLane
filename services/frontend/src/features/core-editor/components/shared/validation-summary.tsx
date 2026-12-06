import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { cn } from '@/lib/utils'
import type { CoreKitValidationIssue } from '@waylane/core-kit'
import type { Issue, Profile } from '@waylane/xray-config-kit'
import type { WireGuardValidationIssue } from '@waylane/wireguard-config-kit'
import { useTranslation } from 'react-i18next'
import { ChevronDown, AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { groupValidationIssues } from '@/features/core-editor/kit/validation-location'
import { useCoreEditorStore } from '@/features/core-editor/state/core-editor-store'

export type ValidationListItem = { source: 'core-kit'; issue: CoreKitValidationIssue } | { source: 'xray'; issue: Issue } | { source: 'wireguard'; issue: WireGuardValidationIssue }

export function validationListItemPath(item: ValidationListItem): string {
  const p = item.issue.path
  return typeof p === 'string' ? p : ''
}

function formatXrayProfilePath(path: string, profile: Profile | null | undefined): string {
  if (!profile || !path.startsWith('/')) return path
  const parts = path.split('/')
  if (parts.length < 3) return path

  const collection = parts[1]
  if (collection === 'routing' && parts[2] === 'rules') {
    const ruleIndex = Number(parts[3])
    if (!Number.isInteger(ruleIndex) || ruleIndex < 0) return path
    const rule = profile.routing?.rules?.[ruleIndex] as Record<string, unknown> | undefined
    if (!rule) return path
    const label = String(rule.tag ?? rule.outboundTag ?? rule.balancerTag ?? '').trim() || `#${ruleIndex + 1}`
    return ['/', collection, parts[2], label, ...parts.slice(4)].join('/').replace('//', '/')
  }

  const rawIndex = Number(parts[2])
  if (!Number.isInteger(rawIndex) || rawIndex < 1) return path
  const index = rawIndex - 1

  let label = ''
  if (collection === 'inbounds') label = String(profile.inbounds?.[index]?.tag ?? '').trim()
  else if (collection === 'outbounds') label = String(profile.outbounds?.[index]?.tag ?? '').trim()

  if (collection !== 'inbounds' && collection !== 'outbounds') return path
  if (!label) label = `#${rawIndex}`
  return ['/', collection, label, ...parts.slice(3)].join('/').replace('//', '/')
}

/** Same semantics as the “Validation errors” list (not warnings / info-only). */
export function filterValidationListBlockingErrors(items: readonly ValidationListItem[]): ValidationListItem[] {
  return items.filter(i => {
    if (i.source === 'core-kit') return i.issue.severity !== 'warning' && i.issue.severity !== 'info'
    if (i.source === 'xray') return i.issue.severity !== 'warning' && i.issue.severity !== 'info'
    return true
  })
}

export function formatValidationListItemLine(row: ValidationListItem): string {
  if (row.source === 'core-kit') return `${row.issue.path}: ${row.issue.message}`
  if (row.source === 'xray') {
    const code = row.issue.code ? ` [${row.issue.code}]` : ''
    return `${row.issue.path}: ${row.issue.message}${code}`
  }
  return `${row.issue.path}: ${row.issue.message}`
}

export function formatValidationListItemsToastLines(items: ValidationListItem[], limit = 8): string {
  return items.slice(0, limit).map(formatValidationListItemLine).join('\n')
}

/** Keep only issues under a JSON-pointer prefix (e.g. `/inbounds/3` for the third inbound; kit paths are 1-based). */
export function filterValidationListItemsByPathPrefix(items: readonly ValidationListItem[], prefix: string | undefined): ValidationListItem[] {
  if (prefix == null || prefix.trim() === '') return [...items]
  const base = prefix.replace(/\/$/, '')
  return items.filter(item => {
    const p = validationListItemPath(item)
    if (p === '') return false
    return p === base || p.startsWith(`${base}/`)
  })
}

interface ValidationSummaryProps {
  items: readonly ValidationListItem[]
  className?: string
  compact?: boolean
  label?: string
}

function ValidationIssueList({ items }: { items: readonly ValidationListItem[] }) {
  const profile = useCoreEditorStore(s => s.xrayProfile)
  return <ul className="space-y-1 text-xs">
    {items.map((row, idx) => <li key={idx} className="min-w-0 break-words">
      <span className="font-medium">{row.source === 'wireguard' ? row.issue.path : formatXrayProfilePath(row.issue.path, profile)}</span>
      {': '}{row.issue.message}
      {row.source === 'xray' && row.issue.suggestion ? <span className="block ps-2 opacity-90">{row.issue.suggestion}</span> : null}
      {row.source === 'xray' && row.issue.code ? <span className="ms-1 opacity-70">[{row.issue.code}]</span> : null}
    </li>)}
  </ul>
}

function ValidationCounts({ items }: { items: readonly ValidationListItem[] }) {
  const { t } = useTranslation()
  const errors = filterValidationListBlockingErrors(items).length
  return <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums">
    {errors > 0 && <span className="font-medium text-destructive">{t('coreEditor.diagnostics.errorCount', { count: errors })}</span>}
    {items.length > errors && <span className="text-muted-foreground">{t('coreEditor.diagnostics.noteCount', { count: items.length - errors })}</span>}
  </span>
}

/** The full list remains available; compact mode does not change validation. */
export function ValidationSummary({ items, className, compact = false, label }: ValidationSummaryProps) {
  const { t } = useTranslation()
  if (items.length === 0) return null
  const errors = filterValidationListBlockingErrors(items)
  const title = label ?? t(errors.length ? 'coreEditor.validationErrors' : 'coreEditor.validationWarnings')
  if (compact) return <details className={cn('group rounded-md border px-3 py-2', errors.length > 0 && 'border-destructive/40', className)}>
    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 text-sm [&::-webkit-details-marker]:hidden">
      <AlertCircle className={cn('size-4 shrink-0', errors.length ? 'text-destructive' : 'text-muted-foreground')} aria-hidden />
      <span className="font-medium">{title}</span>
      <ValidationCounts items={items} />
      <ChevronDown className="ms-auto size-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden />
    </summary>
    <div className="mt-2 border-t pt-2"><ValidationIssueList items={items} /></div>
  </details>
  return <Alert variant={errors.length ? 'destructive' : 'default'} className={cn(className)}>
    <AlertTitle>{title}</AlertTitle>
    <AlertDescription><ValidationIssueList items={items} /></AlertDescription>
  </Alert>
}

/** One compact overview, with section-local destinations and every issue retained. */
export function CoreValidationOverview({ items }: { items: readonly ValidationListItem[] }) {
  const { t } = useTranslation()
  const kind = useCoreEditorStore(s => s.kind)
  const activeSection = useCoreEditorStore(s => s.activeSection)
  const setActiveSection = useCoreEditorStore(s => s.setActiveSection)
  const rawPending = useCoreEditorStore(s => s.monacoDirty || s.rawSectionPending)
  if (items.length === 0) return null
  const errors = filterValidationListBlockingErrors(items)
  const groups = groupValidationIssues(kind, items)
  return <details className={cn('group rounded-md border px-3 py-2', errors.length > 0 && 'border-destructive/40')} data-testid="core-validation-overview">
    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 text-sm [&::-webkit-details-marker]:hidden">
      <AlertCircle className={cn('size-4 shrink-0', errors.length ? 'text-destructive' : 'text-muted-foreground')} aria-hidden />
      <span className="font-medium">{t('coreEditor.diagnostics.title')}</span>
      <ValidationCounts items={items} />
      <ChevronDown className="ms-auto size-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden />
    </summary>
    <div className="mt-2 space-y-3 border-t pt-2">
      {[...groups].map(([section, group]) => <section key={section} className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-sm">{t(section === 'other' ? 'coreEditor.diagnostics.other' : 'coreEditor.section.' + section)}</span>
          <ValidationCounts items={group} />
          {section !== 'other' && section !== activeSection && <Button type="button" size="sm" variant="ghost" className="ms-auto h-7" disabled={rawPending} onClick={() => setActiveSection(section)}>
            {t('coreEditor.diagnostics.openSection')}
          </Button>}
        </div>
        <ValidationIssueList items={group} />
      </section>)}
    </div>
  </details>
}
