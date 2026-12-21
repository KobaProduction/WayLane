import { EndpointTable } from '../shared/endpoint-table'
import { describeOutbound, outboundUsage, outboundOptions } from '../../lib/numeric-endpoints'

import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { OutboundLatencyTestDialog } from './outbound-latency-test-dialog'
import { useMemo } from 'react'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { Gauge } from 'lucide-react'
import { OutboundDetailDialog } from './outbound-detail-dialog'
import { useXrayOutboundsEditor, type XrayOutboundsEditor } from './use-xray-outbounds-editor'

type Part = { model: XrayOutboundsEditor }

function OutboundsTable({ model }: Part) {
  const { t, outbounds, hasOutbounds, setLatencyTestScope } = model
  const usage = useMemo(() => outboundUsage(model.profile), [model.profile])
  return (
    <EndpointTable direction="outbound" data={outbounds} describe={row => describeOutbound(row, usage)}
      protocols={outboundOptions.map(option => ({ ...option, create: () => model.add(option.value) }))}
      validationCollection="outbounds"
      toolbarActions={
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
      }
      getRowId={(_row, i) => String(i)}
        minRowCount={1}
        minRowCountMessage={t('coreEditor.outbound.keepAtLeastOne', {
          defaultValue: 'At least one outbound is required.',
        })}
      onRowClick={(_row, index) => model.beginEdit(index)}
      removalBlockers={model.blockers}
      onRemoveRow={model.removeAt}
      onBulkRemove={model.removeMany}
      enableReorder
      onReorder={model.reorder}
        getRowActions={row => [
          {
            key: 'latency-test',
            label: t('coreEditor.outbound.latency.menu'),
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
