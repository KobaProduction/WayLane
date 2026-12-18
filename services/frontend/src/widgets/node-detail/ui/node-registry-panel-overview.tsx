import type { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { NODE_PRIMARY_TABS, primaryNodeTab, observedWssPresence, type NodeRegistration, type NodeWssObservation } from '@/entities/node'
import { NodeControlEvents } from '@/entities/node-event'
import { Table, TableBody, TableCell, TableRow } from '@/shared/ui/table'
import { Button } from '@/shared/ui/button'
import { CardHeader } from '@/shared/ui/card'
import { Input } from '@/shared/ui/input'
import { Badge } from '@/shared/ui/badge'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/shared/ui/alert-dialog'
import type { NodeRegistryAccess, NodeRenaming, NodeRegistrationActions, RegistryPanelTab, RegistryReturnStatus } from './node-registry-panel-state'
import { isRegistryOperationTab, isRegistryXrayTab } from './node-registry-panel-state'

export type RegistryTranslate = ReturnType<typeof useTranslation>['t']
type Observation = { wssCheckedAt: number | null; observations: NodeWssObservation[] | null }

type RegistryHeaderProps = {
  currentNode?: NodeRegistration
  returnUrl: string
  t: RegistryTranslate
  detailTab: RegistryPanelTab
  returnStatus: RegistryReturnStatus
  loading: boolean
  refresh: () => Promise<void>
}

export function NodeRegistryHeader({ currentNode, returnUrl, t, detailTab, returnStatus, loading, refresh }: RegistryHeaderProps) {
  return (
    <CardHeader className="space-y-3 px-0 pb-3 pt-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <Link to={returnUrl} className="text-sm text-primary underline underline-offset-4">{t('nodes.details.back', { defaultValue: 'К списку узлов' })}</Link>
          <h1 className="break-words text-xl font-semibold tracking-tight sm:text-2xl">{currentNode?.display_name ?? t('nodes.details.title', { defaultValue: 'Узел' })}</h1>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={loading}>
          {t('nodes.xrayClients.nodeRefresh', { defaultValue: 'Обновить данные Node' })}
        </Button>
      </div>
      <nav aria-label={t('nodes.details.tabsTitle', { defaultValue: 'Разделы узла' })} className="flex min-w-0 gap-1 overflow-x-auto border-b pb-2">
        {NODE_PRIMARY_TABS.map(tab => <Link key={tab}
          to={`?tab=${tab}${returnStatus === 'all' ? '' : `&returnStatus=${returnStatus}`}`} aria-current={primaryNodeTab(detailTab) === tab ? 'page' : undefined}
          className={`shrink-0 rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring ${primaryNodeTab(detailTab) === tab ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}>
          {tab === 'operations' ? t('nodes.workspace.settings') : tab === 'cores' ? t('nodes.workspace.cores') : t(`nodes.details.tabs.${tab}`, { defaultValue: tab })}
        </Link>)}
      </nav>
    </CardHeader>
  )
}

type RegistryOverviewProps = Observation & {
  node: NodeRegistration
  canApprove: boolean
  t: RegistryTranslate
  renaming: NodeRenaming
}

export function NodeRegistryOverview({ node, canApprove, t, renaming, observations, wssCheckedAt }: RegistryOverviewProps) {
  const { nameEditors, renameBusy, setNameEditor, clearNameEditor, renameNode } = renaming
  return (
    <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={observedWssPresence(node.node_uuid, wssCheckedAt, observations) === 'recent' ? 'green' : 'outline'}>
          {t('nodes.workspace.connection.' + observedWssPresence(node.node_uuid, wssCheckedAt, observations))}
        </Badge>
        {node.status !== 'approved' && <Badge variant={node.status === 'pending' ? 'yellow' : 'red'}>{t('nodes.nodeStatus.' + node.status)}</Badge>}
        {wssCheckedAt !== null && <span className="text-xs text-muted-foreground">{t('nodes.workspace.checkedAt')}: {new Date(wssCheckedAt).toLocaleTimeString()}</span>}
      </div>
      {canApprove && !(node.node_uuid in nameEditors) && <Button size="sm" variant="outline"
        onClick={() => setNameEditor(node.node_uuid, node.display_name)}>{t('nodes.registryOverview.rename')}</Button>}
    </div>
    {canApprove && node.node_uuid in nameEditors && (
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Новое название ноды" value={nameEditors[node.node_uuid]}
          maxLength={128} className="max-w-xs"
          onChange={event => setNameEditor(node.node_uuid, event.target.value)} />
        <Button size="sm" disabled={renameBusy !== null}
          onClick={() => void renameNode(node.node_uuid)}>Сохранить имя</Button>
        <Button size="sm" variant="outline" disabled={renameBusy !== null}
          onClick={() => clearNameEditor(node.node_uuid)}>
          Отмена
        </Button>
      </div>
    )}

    <section aria-label={t('nodes.workspace.serverInfo')}>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-md border px-3 py-2.5 lg:grid-cols-4">
        {[
          [t('nodes.publicAddress'), node.reported_ipv4 ?? node.reported_ipv6 ?? '—'],
          [t('nodes.workspace.cpu'), node.machine_metrics?.cpu_logical_count ?? '—'],
          [t('nodes.workspace.memory'), node.machine_metrics ? (node.machine_metrics.memory_total_bytes / 1024 ** 3).toFixed(1) + ' GiB' : '—'],
          [t('nodes.workspace.load'), node.machine_metrics?.load_1.toFixed(2) ?? '—'],
        ].map(([label, value]) => <div key={label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="mt-1 break-all text-sm font-medium tabular-nums">{value}</dd>
        </div>)}
      </dl>
    </section>
    </>
  )
}

export function NodeRegistryDiagnostics({ node, canReadEvents, t, wssCheckedAt, observations }: Observation & { node: NodeRegistration; canReadEvents: boolean; t: RegistryTranslate }) {
  return (
    <>
    <NodeControlEvents key={node.node_uuid} nodeUuid={node.node_uuid} allowed={canReadEvents} />
    <details className="min-w-0 rounded-md border">
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">{t('nodes.technicalDetails')}</summary>
      <div className="border-t">
        <Table><TableBody>
          {[
            ['UUID', node.node_uuid],
            [t('nodes.workspace.registration'), t('nodes.nodeStatus.' + node.status)],
            [t('nodes.workspace.registrationMode'), node.connection_mode === 'classic' ? 'Classic' : 'Discovery'],
            [t('nodes.lastSeen'), node.last_seen_at ? new Date(node.last_seen_at).toLocaleString() : '—'],
            [t('nodes.workspace.reportedVersion'), node.node_version],
            ['WSS', t('nodes.workspace.connection.' + observedWssPresence(node.node_uuid, wssCheckedAt, observations))],
            [t('nodes.workspace.checkedAt'), wssCheckedAt !== null ? new Date(wssCheckedAt).toLocaleString() : '—'],
            [t('nodes.innerImage'), node.node_image ?? t('nodes.imageUnknown')],
            [t('nodes.connectionAddress'), node.observed_ip ?? '—'],
            [t('nodes.publicAddress'), node.reported_ipv4 ?? node.reported_ipv6 ?? '—'],
            [t('nodes.capabilities'), node.capabilities?.join(', ') || '—'],
            ['OS', node.machine_metrics ? node.machine_metrics.os + '/' + node.machine_metrics.arch : '—'],
          ].map(([label, value]) => <TableRow key={label}><TableCell className="w-[32%] py-1.5 text-xs text-muted-foreground">{label}</TableCell><TableCell className="break-all py-1.5 text-xs">{value}</TableCell></TableRow>)}
        </TableBody></Table>
      </div>
    </details>

    </>
  )
}

const registrySettingsTitle = {
  'core-versions': 'nodeCoreVersions.title',
  operations: 'nodes.workspace.updates',
  registry: 'nodes.workspace.imageRegistry',
} as const

export function NodeRegistrySubNavigation({ detailTab, returnStatus, t }: Pick<RegistryHeaderProps, 'detailTab' | 'returnStatus' | 't'>) {
  return (
    <>
    {primaryNodeTab(detailTab) === 'cores' && detailTab !== 'cores' && <div className="flex flex-wrap items-center gap-3">
      <Link className="text-sm text-primary hover:underline" to={'?tab=cores' + (returnStatus === 'all' ? '' : '&returnStatus=' + returnStatus)}>← {t('nodes.workspace.cores')}</Link>
      <h2 className="text-base font-semibold">{detailTab === 'blazecore' ? 'BlazeCore' : 'Xray'}</h2>
      <Link className="text-sm text-primary hover:underline" to={'?tab=core-versions&core=' + (detailTab === 'blazecore' ? 'blazecore' : 'xray') + (returnStatus === 'all' ? '' : '&returnStatus=' + returnStatus)}>{t('nodeCoreVersions.title')}</Link>
      {(detailTab === 'xray' || detailTab === 'tls') && <Link className="text-sm text-primary hover:underline" to={'?tab=' + (detailTab === 'tls' ? 'xray' : 'tls') + (returnStatus === 'all' ? '' : '&returnStatus=' + returnStatus)}>{detailTab === 'tls' ? t('nodes.workspace.coreConfiguration') : t('nodes.details.tabs.tls')}</Link>}
    </div>}
    {primaryNodeTab(detailTab) === 'operations' && <div className="flex flex-wrap gap-2 border-b pb-3">
      {(['core-versions', 'operations', 'registry'] as const).map(tab => <Link key={tab} to={'?tab=' + tab + (returnStatus === 'all' ? '' : '&returnStatus=' + returnStatus)}
        aria-current={tab === detailTab ? 'page' : undefined} className={'rounded-md px-3 py-2 text-sm ' + (tab === detailTab ? 'bg-muted font-medium' : 'text-muted-foreground hover:bg-muted')}>
        {t(registrySettingsTitle[tab])}</Link>)}
    </div>}
    </>
  )
}

export function NodeRegistryStatusNotes({ detailTab, node, t, canApprove, canReconnect, canManageXray }: Pick<NodeRegistryAccess, 'canApprove' | 'canReconnect' | 'canManageXray'> & { detailTab: RegistryPanelTab; node: NodeRegistration; t: RegistryTranslate }) {
  return (
    <>
    {detailTab !== 'overview' && node.status !== 'approved' && <p role="status" className="text-sm text-muted-foreground">
      {t('nodes.details.notApproved', { defaultValue: 'Операции доступны после подтверждения Node.' })}
    </p>}
    {isRegistryOperationTab(detailTab) && node.status === 'approved' && !canApprove && (detailTab !== 'operations' || !canReconnect) && <p role="status" className="text-sm text-muted-foreground">
      {t('nodes.details.noRegistryAccess', { defaultValue: 'Для управления Registry необходимы права изменения Node.' })}
    </p>}
    {isRegistryXrayTab(detailTab) && node.status === 'approved' &&
      (!canManageXray || !node.capabilities?.includes('xray.protobuf.binary')) && <p role="status" className="text-sm text-muted-foreground">
        {t('nodes.details.xrayUnavailable', { defaultValue: 'Управление Xray на этой Node недоступно или не разрешено.' })}
      </p>}
    </>
  )
}

export function RevokeNodeRegistration({ node, actions }: { node: NodeRegistration; actions: NodeRegistrationActions }) {
  const { loading, decide } = actions
  return (
    <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="outline" className="text-destructive" size="sm" disabled={loading}>Отозвать регистрацию</Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Отозвать регистрацию этой Node?</AlertDialogTitle>
            <AlertDialogDescription>
              Node потеряет разрешение на управление через WayLane. Отозванную регистрацию нельзя подтвердить повторно — понадобится новая регистрация Node.
              Agent и файлы на сервере этой операцией не удаляются.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Отмена</AlertDialogCancel>
            <AlertDialogAction disabled={loading} onClick={() => void decide(node.node_uuid, 'revoke')}>Отозвать</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
