import { EndpointTable } from '../shared/endpoint-table'
import { describeOutbound, outboundUsage, outboundOptions } from '../../lib/numeric-endpoints'

import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { useOutboundLatency } from '../shared/outbound-latency'
import { useMemo } from 'react'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { OutboundDetailDialog } from './outbound-detail-dialog'
import { useXrayOutboundsEditor, type XrayOutboundsEditor } from './use-xray-outbounds-editor'

type Part = { model: XrayOutboundsEditor }

function OutboundsTable({ model }: Part) {
  const { t, outbounds, coreId } = model
  const test = useOutboundLatency(coreId, outbounds.map(row => String(row.tag ?? '')))
  const usage = useMemo(() => outboundUsage(model.profile), [model.profile])
  return (
    <>
    {test.dialog}
    <EndpointTable direction="outbound" data={outbounds} describe={row => describeOutbound(row, usage)}
      protocols={outboundOptions.map(option => ({ ...option, create: () => model.add(option.value) }))}
      validationCollection="outbounds"
      toolbarActions={test.button}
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
      getRowActions={row => [test.action(String(row.tag ?? ''))]}
    />
    </>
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
  const { profile } = model
  if (!profile) return null
  return (
    <div className="space-y-6">
      <OutboundsTable model={model} />
      <OutboundDetailDialog model={model} />
      <FinishCurrentOutbound model={model} />
    </div>
  )
}
