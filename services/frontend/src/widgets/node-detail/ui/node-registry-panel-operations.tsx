import { useEffect } from 'react'
import { NodeReleaseStatus, OFFICIAL_NODE_REPOSITORY, withNodeReleaseRepository, type NodeRegistration } from '@/entities/node'
import { NodeRegistryCredentials } from '@/features/manage-node-credentials'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import type { RegistryLifecycle } from './node-registry-panel-state'
import type { RegistryTranslate } from './node-registry-panel-overview'

type RegistryOperationsProps = {
  node: NodeRegistration
  detailTab: 'operations' | 'registry'
  canApprove: boolean
  canReconnect: boolean
  lifecycle: RegistryLifecycle
  t: RegistryTranslate
}

type RegistryReleaseProps = { node: NodeRegistration; lifecycle: RegistryLifecycle }

function NodeRegistryReleaseFields({ node, lifecycle }: RegistryReleaseProps) {
  const { registryProfiles, releaseTargets, releaseBusy, setReleaseTargets } = lifecycle
  return (
    <>
    <div className="grid max-w-4xl gap-2 md:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)]">
    <select aria-label="Registry для обновления Node"
      className="border-input bg-background min-h-9 w-full rounded-md border px-3 py-1 text-sm"
      value={(registryProfiles[node.node_uuid] ?? [])
        .find(profile => (releaseTargets[node.node_uuid] ?? '').startsWith(profile.repository + '@sha256:'))?.repository
        ?? (registryProfiles[node.node_uuid]?.find(profile => profile.is_default)?.repository ?? '')}
      disabled={!registryProfiles[node.node_uuid] || releaseBusy}
      onChange={event => setReleaseTargets(previous => ({ ...previous,
        [node.node_uuid]: withNodeReleaseRepository(event.target.value),
      }))}>
      {!registryProfiles[node.node_uuid] && <option value="">Реестры не загружены</option>}
      {(registryProfiles[node.node_uuid] ?? []).map(profile => (
        <option key={profile.repository} value={profile.repository}>
          {profile.repository === OFFICIAL_NODE_REPOSITORY ? 'GitHub Container Registry (GHCR)' : 'Собственный Registry'} — {profile.repository}
        </option>
      ))}
    </select>
    <Input aria-label="Новый digest Node" className="font-mono text-xs"
      placeholder={OFFICIAL_NODE_REPOSITORY + '@sha256:...'}
      value={releaseTargets[node.node_uuid] ?? ''}
      onChange={e => setReleaseTargets(prev => ({ ...prev, [node.node_uuid]: e.target.value }))} disabled={releaseBusy || !registryProfiles[node.node_uuid]} />
    </div>
    <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">Как указать версию образа</summary><p className="py-1">Укажите полный SHA-256 digest из выбранного реестра. Один и тот же тег может иметь разные digest в разных реестрах.</p></details>
    </>
  )
}

function NodeRegistryReleaseActions({ node, lifecycle, canApprove, canReconnect: mayReconnect }: RegistryReleaseProps & Pick<RegistryOperationsProps, 'canApprove' | 'canReconnect'>) {
  const { releaseStates, registryProfiles, releaseBusy, requestNodeLifecycle, loadNodeLifecycle, loadNodeRegistries } = lifecycle
  const operation = releaseStates[node.node_uuid]
  useEffect(() => {
    if (!operation || !['pending', 'queued', 'running'].includes(operation.status)) return
    const handle = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadNodeLifecycle(node.node_uuid)
    }, 3_000)
    return () => window.clearInterval(handle)
  }, [node.node_uuid, operation, loadNodeLifecycle])
  const busy = releaseBusy || !operation || ['pending', 'queued', 'running'].includes(operation?.status ?? '')
  const canUpdate = canApprove && !busy && Boolean(registryProfiles[node.node_uuid]) && Boolean(node.capabilities?.includes('node.release.v1'))
  const canReconnect = mayReconnect && !busy && Boolean(node.capabilities?.includes('node.reconnect.v1'))
  return (
    <>
    <div className="flex flex-wrap gap-2">
      {canApprove && <Button size="sm" disabled={!canUpdate}
        onClick={() => void requestNodeLifecycle(node.node_uuid, 'update')}>
        Обновить ПО узла
      </Button>}
      {mayReconnect && <Button size="sm" variant="outline"
        disabled={!canReconnect}
        onClick={() => void requestNodeLifecycle(node.node_uuid, 'reconnect')}>
        Переподключить узел
      </Button>}
      <Button size="sm" variant="ghost"
        onClick={() => { void loadNodeLifecycle(node.node_uuid); void loadNodeRegistries(node.node_uuid) }}>Обновить состояние</Button>
    </div>
    <NodeReleaseStatus operation={releaseStates[node.node_uuid]} />
    </>
  )
}

function NodeImageRegistryCredentials({ node, canApprove, lifecycle }: Pick<RegistryOperationsProps, 'node' | 'canApprove' | 'lifecycle'>) {
  const { registryProfiles, registryDraft, setRegistryDraft, registryBusy, saveNodeRegistry, setDefaultNodeRegistry, deleteNodeRegistry, loadNodeRegistries } = lifecycle
  return (
    <NodeRegistryCredentials
        key={node.node_uuid}
        profiles={registryProfiles[node.node_uuid]}
        draft={registryDraft}
        setDraft={setRegistryDraft}
        busy={registryBusy}
        canUpdate={canApprove}
        onSave={draft => saveNodeRegistry(node.node_uuid, draft)}
        onSetDefault={repository => void setDefaultNodeRegistry(node.node_uuid, repository)}
        onDelete={repository => void deleteNodeRegistry(node.node_uuid, repository)}
        onRefresh={() => void loadNodeRegistries(node.node_uuid)}
      />
  )
}

export function NodeRegistryOperations({ node, detailTab, canApprove, canReconnect, lifecycle, t }: RegistryOperationsProps) {
  const updating = detailTab === 'operations'
  return (
    <div className="space-y-2 border-t pt-3">
      {updating && <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">{t('nodes.workspace.updates')}</p>
        {!node.capabilities?.includes('node.release.v1') && <span className="text-muted-foreground text-xs">{t('nodes.releaseUnavailable')}</span>}
      </div>}
      {lifecycle.releaseTarget === node.node_uuid && (
        <div className="space-y-3">
          {updating ? (
            <>
              {canApprove && <><p className="text-muted-foreground text-xs">{t('nodes.workspace.updateWarning')}</p>
                <NodeRegistryReleaseFields node={node} lifecycle={lifecycle} /></>}
              <NodeRegistryReleaseActions {...{ node, lifecycle, canApprove, canReconnect }} />
            </>
          ) : <NodeImageRegistryCredentials {...{ node, canApprove, lifecycle }} />}
        </div>
      )}
    </div>
  )
}

export function NodeRegistryConfirmations({ lifecycle, t }: { lifecycle: RegistryLifecycle; t: RegistryTranslate }) {
  const { releaseConfirmation, setReleaseConfirmation, releaseBusy, confirmNodeLifecycle, registryConfirmation, setRegistryConfirmation, registryBusy, confirmRegistryDelete } = lifecycle
  return (
    <>
    <AlertDialog open={releaseConfirmation !== null} onOpenChange={open => { if (!open) setReleaseConfirmation(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{t('nodes.workspace.' + (releaseConfirmation?.action === 'update' ? 'confirmUpdate' : 'confirmReconnect'))}</AlertDialogTitle>
        <AlertDialogDescription>{t('nodes.workspace.' + (releaseConfirmation?.action === 'update' ? 'updateWarning' : 'reconnectWarning'))}</AlertDialogDescription>
      </AlertDialogHeader>
        {releaseConfirmation?.action === 'update' && <p className="break-all text-xs text-muted-foreground">{releaseConfirmation.image}</p>}
        <AlertDialogFooter><AlertDialogCancel>{t('nodes.blazecore.cancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={releaseBusy} onClick={event => { event.preventDefault(); void confirmNodeLifecycle() }}>{t('nodes.blazecore.confirm')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={registryConfirmation !== null} onOpenChange={open => { if (!open) setRegistryConfirmation(null) }}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{t('nodes.workspace.confirmRegistryDelete')}</AlertDialogTitle>
        <AlertDialogDescription>{registryConfirmation?.repository}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{t('nodes.blazecore.cancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={registryBusy} onClick={event => { event.preventDefault(); void confirmRegistryDelete() }}>{t('nodes.blazecore.confirm')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  )
}
