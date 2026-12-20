import { SectionAddButton } from '../shared/section-add-button'

import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { CoreEditorDataTable } from '../shared/core-editor-data-table'
import { OutboundLatencyTestDialog } from './outbound-latency-test-dialog'
import type { ColumnDef } from '@tanstack/react-table'
import type { Outbound } from '@waylane/xray-config-kit'
import { useMemo } from 'react'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { Gauge } from 'lucide-react'
import { OutboundDetailDialog } from './outbound-detail-dialog'
import { useXrayOutboundsEditor, type XrayOutboundsEditor } from './use-xray-outbounds-editor'

function outboundSearchHaystack(ob: Outbound): string {
  return [ob.tag, ob.protocol, 'sendThrough' in ob ? String(ob.sendThrough ?? '') : ''].join(' ')
}

type Part = { model: XrayOutboundsEditor }

function OutboundsTable({ model }: Part) {
  const { t, outbounds, hasOutbounds, setLatencyTestScope } = model
  const columns = useMemo<ColumnDef<Outbound, unknown>[]>(
    () => [
      {
        id: 'index',
        header: '#',
        cell: ({ row }) => row.index + 1,
      },
      {
        accessorKey: 'tag',
        header: () => t('coreEditor.col.tag', { defaultValue: 'Tag' }),
        cell: ({ row }) => <span className="text-xs">{row.original.tag}</span>,
      },
      {
        accessorKey: 'protocol',
        header: () => t('coreEditor.col.protocol', { defaultValue: 'Protocol' }),
        cell: ({ row }) => row.original.protocol,
      },
    ],
    [t],
  )
  return (
      <CoreEditorDataTable
        columns={columns}
        data={outbounds}
        validationCollection="outbounds"
        toolbarActions={<div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 px-2 sm:px-3"
            disabled={!hasOutbounds}
            onClick={() => setLatencyTestScope({ mode: 'all' })}
            aria-label={t('coreEditor.outbound.latency.menu')}
          >
            <Gauge className="h-4 w-4" />
            <span className="hidden sm:inline">{t('coreEditor.outbound.latency.menu')}</span>
          </Button>
          <SectionAddButton label="coreEditor.outbound.add" onClick={model.add} />
        </div>}
        getSearchableText={outboundSearchHaystack}
        getRowId={(_row: Outbound, i: number) => String(i)}
        minRowCount={1}
        minRowCountMessage={t('coreEditor.outbound.keepAtLeastOne', {
          defaultValue: 'At least one outbound is required.',
        })}
      onRowClick={(_row, index) => model.beginEdit(index)}
      onRemoveRow={model.removeAt}
      onBulkRemove={model.removeMany}
      enableReorder
      onReorder={model.reorder}
        getRowActions={row => [
          {
            key: 'latency-test',
            label: 'Проверить состояние на Node',
            icon: <Gauge className="size-4 shrink-0" />,
            disabled: !String(row.tag ?? '').trim(),
            onSelect: () => setLatencyTestScope({ mode: 'single', outboundTag: String(row.tag ?? '') }),
          },
        ]}
      />
  )
}

function FinishCurrentOutbound({ model }: Part) {
  const dir = useDirDetection()
  const { t, blockAddWhileDraftOpen, setBlockAddWhileDraftOpen } = model
  return (
      <AlertDialog open={blockAddWhileDraftOpen} onOpenChange={setBlockAddWhileDraftOpen}>
        <AlertDialogContent dir={dir}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('coreEditor.outbound.finishCurrentTitle', { defaultValue: 'Finish the current outbound first' })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('coreEditor.outbound.finishCurrentDescription', {
                defaultValue: 'Add it to the list, or close the dialog and discard the draft, before starting another outbound.',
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

export function XrayOutboundsSection() {
  const model = useXrayOutboundsEditor()
  const { profile, latencyTestScope, setLatencyTestScope, coreId } = model
  if (!profile) return null
  return (
    <div className="space-y-6">
      <OutboundsTable model={model} />
      <OutboundLatencyTestDialog
        open={latencyTestScope !== null}
        onOpenChange={open => {
          if (!open) setLatencyTestScope(null)
        }}
        scope={latencyTestScope}
        coreId={coreId}
      />
      <OutboundDetailDialog model={model} />
      <FinishCurrentOutbound model={model} />
    </div>
  )
}
