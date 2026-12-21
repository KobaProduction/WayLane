import { SectionAddButton } from '../shared/section-add-button'

import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { PathTable } from '../shared/path-table'
import { RoutingTopologyOverview } from './routing-topology-overview'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useTranslation } from 'react-i18next'
import { cn } from '@/shared/lib/utils'
import { Eye } from 'lucide-react'
import type { RoutingBalancer } from '@waylane/xray-config-kit'
import { useXrayBalancerEditor, type XrayBalancerEditor } from '../../model/use-xray-balancer-editor'
import { XrayBalancerDialog } from './xray-balancer-dialog'
import { XrayObservationDialog } from './xray-observation-dialog'

type BalancerPart = { editor: XrayBalancerEditor }

function describeBalancer(balancer: RoutingBalancer) {
  return { name: balancer.tag, members: balancer.selector ?? [], strategy: balancer.strategy?.type,
    fallback: balancer.fallbackTag }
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
  const { balancers } = editor
  return (
    <PathTable section="balancers" describe={describeBalancer}
      data={balancers}
      validationCollection="routing/balancers"
      toolbarActions={<div className="flex items-center gap-2">
        <ObservationButton editor={editor} />
        <SectionAddButton label="coreEditor.blaze.add_groups" onClick={editor.add} />
      </div>}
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
