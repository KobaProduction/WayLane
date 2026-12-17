import { Alert, AlertDescription, AlertTitle } from '@/shared/ui/alert'
import { cn } from '@/shared/lib/utils'
import { useTranslation } from 'react-i18next'
import { ChevronDown, AlertCircle } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { groupValidationIssues } from '../../lib/validation-location'
import { useCoreEditorStore } from '../../model/core-editor-store'

import {
  filterValidationListBlockingErrors, formatXrayProfilePath, type ValidationListItem,
} from '../../lib/validation-items'
export {
  filterValidationListBlockingErrors, filterValidationListItemsByPathPrefix, formatValidationListItemLine,
  formatValidationListItemsToastLines, validationListItemPath, type ValidationListItem,
} from '../../lib/validation-items'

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
