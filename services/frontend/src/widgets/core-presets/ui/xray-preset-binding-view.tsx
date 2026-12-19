import { coreConfigurationDocumentUrl } from '@/entities/core-config'
import type { RefObject } from 'react'
import { Link } from 'react-router'
import { Button } from '@/shared/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/shared/ui/alert-dialog'
import type { CorePresetKind, CorePresetTarget } from '@/entities/core-preset'
import type {
  Preset, PresetBindingStatus, PresetBindingTarget, PresetCatalogSelection, PresetTranslate, WorkspaceTranslate,
} from './xray-preset-workspace-state'

type PresetBindingsProps = {
  kind: CorePresetKind
  selected: Preset
  cores: CorePresetTarget[]
  presets: Preset[]
  canUpdate: boolean
  canReadNodes: boolean
  canAct: boolean
  target: PresetBindingTarget
  bindingStatus: PresetBindingStatus
  groupedBindings: PresetCatalogSelection['groupedBindings']
  usageSection: RefObject<HTMLElement | null>
  tx: WorkspaceTranslate
  t: PresetTranslate
  attach: () => void
  applyCore: (id: number) => void
}

function PresetTargetControls({ kind, selected, cores, presets, canAct, target, bindingStatus, tx, t, attach }: PresetBindingsProps) {
  const { selectedCore, setSelectedCore, selectedInbound, setSelectedInbound, availableInbounds } = target
  const { targetBinding, bindingValid, replacingBinding, portableBlocker } = bindingStatus
  return (
    <>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className="space-y-2 text-sm"><span>{tx('savedCore')}</span>
          <select className="bg-background h-10 w-full rounded-md border px-2" value={selectedCore} disabled={!canAct} aria-label={tx('coreSelect')}
            onChange={e=>{setSelectedCore(e.target.value);setSelectedInbound(kind==='routing'?'__routing__':'')}}>
            <option value="">{tx('chooseCore')}</option>
            {cores.map(core=><option value={core.core_id} key={core.core_id}>{core.core_name}</option>)}
          </select>
        </label>
        <label className="space-y-2 text-sm"><span>{kind==='routing' ? tx('routing') : tx('inboundLabel')}</span>
          <select className="bg-background h-10 w-full rounded-md border px-2" value={selectedInbound} disabled={!canAct || !selectedCore} aria-label={tx('inboundSelect')}
            onChange={e=>setSelectedInbound(e.target.value)}>
            <option value="">{tx('chooseInbound')}</option>
            {availableInbounds.map(item=><option value={item.tag} key={item.tag}>{item.tag}</option>)}
          </select>
        </label>
      </div>
      {portableBlocker && <p role="status" className="text-sm text-muted-foreground">{t(`nodes.presets.blocks.${portableBlocker}`)}</p>}
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button disabled={!canAct || !bindingValid} size="sm">{tx('bindingButton')}</Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>{tx('bindTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('nodes.presets.workspace.bindingTarget', { preset: selected.name, core: cores.find(item => String(item.core_id) === selectedCore)?.core_name ?? selectedCore, target: selectedInbound === '__routing__' ? tx('routing') : selectedInbound })} {replacingBinding ? t('nodes.presets.workspace.replaceBindingDescription', { name: presets.find(item => item.id === targetBinding?.preset_id)?.name ?? tx('unknownPreset') }) : ''} {tx('bindDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>{tx('cancel')}</AlertDialogCancel><AlertDialogAction onClick={attach}>{tx('bindConfirm')}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function PresetBindingUses({ kind, canReadNodes, canUpdate, canAct, cores, groupedBindings, tx, applyCore }: PresetBindingsProps) {
  return (
    <div className="space-y-2 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{tx('usedWhere')}</p>
        {canReadNodes && <Link to="/nodes" className="text-xs text-primary hover:underline">{tx('serverStatusLink')}</Link>}
      </div>
      <p className="text-xs text-muted-foreground">{tx('runtimeStatusNote')}</p>
      {groupedBindings.length === 0 ? <p role="status" className="text-sm text-muted-foreground">{tx('unused')}</p> :
        <div className="min-w-0 overflow-hidden rounded-md border">
          <Table aria-label={tx('usedWhere')}>
            <TableHeader><TableRow className="hover:bg-transparent">
              <TableHead className="h-8 text-start">{tx('savedCore')}</TableHead>
              <TableHead className="h-8 text-start">{kind === 'routing' ? tx('routing') : tx('inboundLabel')}</TableHead>
              {canUpdate && <TableHead className="h-8 text-end"><span className="sr-only">{tx('applyButton')}</span></TableHead>}
            </TableRow></TableHeader>
            <TableBody>{groupedBindings.map(group => <TableRow key={group.coreId}>
              <TableCell className="py-1.5 min-w-0 break-words">{canUpdate ? <Link className="font-medium text-primary hover:underline" to={coreConfigurationDocumentUrl(group.coreId, 'xray')}>{cores.find(c=>c.core_id===group.coreId)?.core_name ?? `Core #${group.coreId}`}</Link> : <span>{cores.find(c=>c.core_id===group.coreId)?.core_name ?? `Core #${group.coreId}`}</span>}</TableCell>
              <TableCell className="py-1.5 break-all text-xs text-muted-foreground">{group.items.map(item => item.inbound_tag === '__routing__' ? tx('routing') : item.inbound_tag).join(', ')}</TableCell>
              {canUpdate && <TableCell className="py-1 text-end">
                <AlertDialog>
                  <AlertDialogTrigger asChild><Button type="button" variant="outline" size="sm" disabled={!canAct}>{tx('applyButton')}</Button></AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader><AlertDialogTitle>{tx('applyTitle')}</AlertDialogTitle>
                      <AlertDialogDescription>{tx('applyDescription')}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter><AlertDialogCancel>{tx('cancel')}</AlertDialogCancel><AlertDialogAction onClick={() => applyCore(group.coreId)}>{tx('queue')}</AlertDialogAction></AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </TableCell>}
            </TableRow>)}</TableBody>
          </Table>
        </div>}
    </div>
  )
}

export function XrayPresetBindings(props: PresetBindingsProps) {
  const { usageSection, tx, canUpdate } = props
  return (
    <section ref={usageSection} className="space-y-3 rounded-md border p-3">
      <h3 className="text-base font-semibold">{tx('bindingsHeading')}</h3>
      <p className="text-sm text-muted-foreground">{tx('bindingHint')}</p>
      {canUpdate && <PresetTargetControls {...props} />}
      <PresetBindingUses {...props} />
    </section>
  )
}
