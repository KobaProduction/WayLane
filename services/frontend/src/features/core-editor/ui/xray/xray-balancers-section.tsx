import { SectionAddButton } from '../shared/section-add-button'

import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { CoreEditorDataTable } from '../shared/core-editor-data-table'
import { RoutingTopologyOverview } from './routing-topology-overview'
import useDirDetection from '@/shared/lib/use-dir-detection'
import type { ColumnDef } from '@tanstack/react-table'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/shared/lib/utils'
import { Eye } from 'lucide-react'
import type { RoutingBalancer } from '@waylane/xray-config-kit'
import { useXrayBalancerEditor, type XrayBalancerEditor } from '../../model/use-xray-balancer-editor'
import { XrayBalancerDialog } from './xray-balancer-dialog'
import { XrayObservationDialog } from './xray-observation-dialog'

function balancerSelectorSummary(b: RoutingBalancer): string {
  const s = b.selector ?? []
  if (s.length === 0) return ''
  if (s.length <= 2) return s.join(', ')
  return `${s.slice(0, 2).join(', ')} (+${s.length - 2})`
}

function balancerSearchHaystack(b: RoutingBalancer): string {
  const parts: string[] = [b.tag, b.fallbackTag ?? '', b.strategy?.type ?? '', ...(b.selector ?? [])]
  const st = b.strategy
  if (st?.settings !== undefined && st.settings !== null) {
    try {
      parts.push(JSON.stringify(st.settings))
    } catch {
      parts.push(String(st.settings))
    }
  }
  try {
    parts.push(JSON.stringify(b))
  } catch {
    parts.push(String(b))
  }
  return parts.join(' ')
}

type Text = ReturnType<typeof useTranslation>['t']
type BalancerColumn = ColumnDef<RoutingBalancer, unknown>
type BalancerPart = { editor: XrayBalancerEditor }

function SelectorCell({ balancer }: { balancer: RoutingBalancer }) {
  const full = (balancer.selector ?? []).join(', ')
  const summary = balancerSelectorSummary(balancer)
  return <span className="line-clamp-2 max-w-72 min-w-0 text-xs" title={full || undefined}>{summary || '—'}</span>
}

function tagColumns(t: Text): BalancerColumn[] {
  return [
    { id: 'index', header: '#', cell: ({ row }) => row.index + 1 },
    {
      accessorKey: 'tag',
      header: () => t('coreEditor.col.tag', { defaultValue: 'Tag' }),
      cell: ({ row }) => <span className="text-xs">{row.original.tag}</span>,
    },
    {
      id: 'selector',
      header: () => t('coreEditor.balancer.selector', { defaultValue: 'Selector (outbounds)' }),
      cell: ({ row }) => <SelectorCell balancer={row.original} />,
    },
  ]
}

function targetColumns(t: Text): BalancerColumn[] {
  return [
    {
      id: 'fallback',
      header: () => t('coreEditor.balancer.fallback', { defaultValue: 'Fallback' }),
      cell: ({ row }) => {
        const fb = row.original.fallbackTag
        return <span className="text-xs">{fb != null && String(fb) !== '' ? String(fb) : '—'}</span>
      },
    },
    {
      id: 'strategy',
      header: () => t('coreEditor.balancer.strategy', { defaultValue: 'Strategy' }),
      cell: ({ row }) => <span className="text-xs">{row.original.strategy?.type ?? '—'}</span>,
    },
  ]
}

function ObservationButton({ editor }: BalancerPart) {
  const { t } = useTranslation()
  const { observationEnabled, openObservationDialog } = editor.observation
  return (
    <Button
      type="button"
      variant="outline"
      size="icon-md"
      className="relative h-9 w-9 rounded-lg shadow-sm"
      aria-label={t('coreEditor.balancer.observationSources', { defaultValue: 'Observation sources' })}
      title={t('coreEditor.balancer.observationSources', { defaultValue: 'Observation sources' })}
      onClick={openObservationDialog}
    >
      <Eye className="h-4 w-4" />
      <span className={cn('ring-background absolute end-1.5 top-1.5 h-2 w-2 rounded-full ring-2', observationEnabled ? 'bg-green-500' : 'bg-muted-foreground/45')} aria-hidden />
    </Button>
  )
}

function BalancerTable({ editor }: BalancerPart) {
  const { t } = useTranslation()
  const columns = useMemo(() => [...tagColumns(t), ...targetColumns(t)], [t])
  const { balancers } = editor
  return (
    <CoreEditorDataTable
      columns={columns}
      data={balancers}
      validationCollection="routing/balancers"
      toolbarActions={<div className="flex items-center gap-2">
        <ObservationButton editor={editor} />
        <SectionAddButton label="coreEditor.balancer.add" onClick={editor.add} />
      </div>}
      getSearchableText={balancerSearchHaystack}
      searchPlaceholder={t('coreEditor.balancer.searchPlaceholder', {
        defaultValue: 'Search by tag, selector outbounds, strategy…',
      })}
      bulkDeleteTitle={t('coreEditor.balancer.bulkDeleteTitle', {
        defaultValue: 'Remove selected balancers',
      })}
      emptyLabel={t('coreEditor.balancer.emptyBalancers', { defaultValue: 'No balancers' })}
      getRowId={(_, i) => String(i)}
      onRowClick={(_row, index) => editor.editAt(index)}
      onRemoveRow={editor.removeAt}
      onBulkRemove={editor.removeMany}
      enableReorder
      onReorder={editor.reorder}
    />
  )
}

function FinishCurrentBalancer({ editor }: BalancerPart) {
  const dir = useDirDetection()
  const { t } = useTranslation()
  const { blockAddWhileDraftOpen, setBlockAddWhileDraftOpen } = editor
  return (
    <AlertDialog open={blockAddWhileDraftOpen} onOpenChange={setBlockAddWhileDraftOpen}>
      <AlertDialogContent dir={dir}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('coreEditor.balancer.finishCurrentTitle', { defaultValue: 'Finish the current balancer first' })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('coreEditor.balancer.finishCurrentDescription', {
              defaultValue: 'Add it to the list, or close the dialog and discard the draft, before starting another balancer.',
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction type="button" className="sm:min-w-[88px]" onClick={() => setBlockAddWhileDraftOpen(false)}>
            {t('close', { defaultValue: 'Close' })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function XrayBalancersSection() {
  const editor = useXrayBalancerEditor()
  const { profile } = editor
  if (!profile) return null
  return (
    <div className="space-y-6">
      <RoutingTopologyOverview profile={profile} section="balancers" />
      <BalancerTable editor={editor} />
      <XrayBalancerDialog editor={editor} />
      <XrayObservationDialog editor={editor} />
      <FinishCurrentBalancer editor={editor} />
    </div>
  )
}
