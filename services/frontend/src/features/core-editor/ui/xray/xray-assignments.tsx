import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { blocksXrayDeployment, needsXrayObservation, type XrayAssignmentTarget, type XrayAssignmentsInput } from '../../model/xray-assignment-contract'
import { useXrayAssignments, type XrayAssignmentsModel } from '../../model/use-xray-assignments'

type Copy = { tr: (key: string, values?: Record<string, string | number>) => string; shared: (key: string) => string }
type Model = { model: XrayAssignmentsModel; copy: Copy }

function XrayConfirmDialog({ model, copy }: Model) {
  const { dialog: intent, busy, canConfirm, confirm, close } = model
  const { tr, shared } = copy
  if (!intent) return null
  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent showCloseButton={!busy} className="min-w-0 overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{tr('confirmTitle')}</DialogTitle>
        <DialogDescription className="break-words">{tr('confirmDescription', {
          revision: intent.revision, node: intent.displayName, generation: intent.generation,
        })}</DialogDescription>
      </DialogHeader>
      {!canConfirm && <p role="status" className="text-sm text-muted-foreground">{tr('missingTarget')}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={!!busy} onClick={close}>{shared('cancel')}</Button>
        <Button type="button" className="h-auto whitespace-normal" disabled={!canConfirm || !!busy} onClick={() => void confirm()}>
          {tr('confirm')}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

function XrayDeploymentStatuses({ model, copy, canApply }: Model & { canApply: boolean }) {
  const { deployments, recheck, busy } = model
  const { tr } = copy
  return <>
    {Object.values(deployments).map(item => item && (
      <div key={item.intent.nodeUuid} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm"
        aria-busy={busy?.nodeUuid === item.intent.nodeUuid}>
        <p role="status" className="min-w-0 break-words">
          <bdi>{item.intent.displayName}</bdi> · {item.intent.revision > 0 && <>{tr('receiptRevision', { revision: item.intent.revision })} · </>} {tr(item.status, { generation: item.intent.intendedGeneration })}
        </p>
        {canApply && needsXrayObservation(item) && <Button type="button" size="sm" variant="outline"
          disabled={!!busy} onClick={() => void recheck(item)}>
          {tr(busy?.nodeUuid === item.intent.nodeUuid && busy.kind === 'read' ? 'checking' : 'checkStatus')}
        </Button>}
      </div>
    ))}
  </>
}

function XrayAssignmentRow({ row, model, copy, canApply, blocked }: Model & {
  row: XrayAssignmentTarget; canApply: boolean; blocked: boolean
}) {
  const { tr } = copy
  const { targetIntent, busy, ask, deployments, query } = model
  const intended = targetIntent(row)
  const unavailable = canApply && !blocked && !intended && !query.isFetching && !blocksXrayDeployment(deployments[row.node_uuid])
  return <div data-core-assignment-target={row.node_uuid} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm">
    <Link to={'/nodes/registry/' + row.node_uuid} className="break-all font-medium text-primary">{row.display_name}</Link>
    <span>{row.runtime_status} · {row.applied_generation}/{row.generation}</span>
    {unavailable && <span className="text-muted-foreground">{tr('missingTarget')}</span>}
    {intended && <Button type="button" size="sm" className="h-auto whitespace-normal" disabled={!!busy} onClick={() => ask(row)}>
      {tr('deploy')}
    </Button>}
  </div>
}

/** Xray redeploy and runtime observation are separate from editing or saving the catalogue. */
export function XrayAssignments(input: XrayAssignmentsInput) {
  const { t } = useTranslation()
  const model = useXrayAssignments(input)
  const { query, rows, refresh } = model
  const { canApply, blocked } = input
  const copy: Copy = { tr: (key, values) => t('coreEditor.xrayAssignments.' + key, values), shared: key => t(key) }
  return <section className="space-y-3" aria-label={t('coreEditor.blaze.assignments')}>
    <p className="text-sm text-muted-foreground">{copy.tr('description')}</p>
    <Button size="sm" variant="outline" disabled={query.isFetching || !!model.busy} onClick={refresh}>{t('coreEditor.blaze.pageAssignedReload')}</Button>
    {query.isFetching && <p role="status">{t('coreEditor.blaze.pageAssignedLoading')}</p>}
    {query.isError && <p role="alert">{t('coreEditor.blaze.pageAssignedError')}</p>}
    {query.isSuccess && rows.length === 0 && <p className="rounded-md border p-4 text-sm">{t('coreEditor.blaze.pageAssignedEmpty')}</p>}
    {canApply && blocked && <p role="status" className="text-sm text-muted-foreground">{copy.tr('blocked')}</p>}
    <XrayDeploymentStatuses model={model} copy={copy} canApply={canApply} />
    {rows.map(row => <XrayAssignmentRow key={row.node_uuid} row={row} model={model} copy={copy} canApply={canApply} blocked={blocked} />)}
    {canApply && <XrayConfirmDialog model={model} copy={copy} />}
  </section>
}
