import { nodeAddresses, releaseLabel } from '@/entities/node'
import type { ReactNode } from 'react'
import type { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { NODE_PRIMARY_TABS, primaryNodeTab, observedWssPresence, nodeSupportsCore, type NodeRegistration, type NodeWssObservation } from '@/entities/node'
import { NodeControlEvents } from '@/entities/node-event'
import { Table, TableBody, TableCell, TableRow } from '@/shared/ui/table'
import { Button } from '@/shared/ui/button'
import { Card, CardContent } from '@/shared/ui/card'
import { cn } from '@/shared/lib/utils'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/shared/ui/collapsible'
import { ChevronDown } from 'lucide-react'
import { Input } from '@/shared/ui/input'
import { Badge } from '@/shared/ui/badge'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/shared/ui/alert-dialog'
import type { NodeRegistryAccess, NodeRenaming, NodeRegistrationActions, RegistryPanelTab, RegistryReturnStatus } from './node-registry-panel-state'
import { isRegistryXrayTab } from './node-registry-panel-state'

export type RegistryTranslate = ReturnType<typeof useTranslation>['t']
type Observation = { wssCheckedAt: number | null; observations: NodeWssObservation[] | null }

type RegistryHeaderProps = {
  currentNode?: NodeRegistration
  returnUrl: string
  t: RegistryTranslate
  detailTab: RegistryPanelTab
  returnStatus: RegistryReturnStatus
  loading: boolean
  canManageRegistration: boolean
  refresh: () => Promise<void>
}

function nodeTabPath(tab: RegistryPanelTab, returnStatus: RegistryReturnStatus, core?: 'xray' | 'blazecore') {
  const params = new URLSearchParams({ tab })
  if (returnStatus !== 'all') params.set('returnStatus', returnStatus)
  if (core) params.set('core', core)
  return '?' + params.toString()
}

function NodeNavigationLink({ to, current, children }: { to: string; current: boolean; children: ReactNode }) {
  return <Button asChild variant="ghost" size="sm" className={cn(
    'h-9 shrink-0 rounded-none border-b-2 border-transparent px-3 font-medium text-muted-foreground',
    current && 'border-primary text-foreground',
  )}>
    <Link to={to} aria-current={current ? 'page' : undefined}>{children}</Link>
  </Button>
}

export function NodeRegistryHeader({ currentNode, returnUrl, t, detailTab, returnStatus, loading, canManageRegistration, refresh }: RegistryHeaderProps) {
  return (
    <header className="space-y-3 pb-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <Button asChild size="sm" variant="link" className="h-auto p-0">
            <Link to={returnUrl}>{t('nodes.details.back')}</Link>
          </Button>
          <h1 className="break-words text-xl font-semibold tracking-tight sm:text-2xl">{currentNode?.display_name ?? t('nodes.details.title')}</h1>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={loading}>
          {t('nodes.workspace.refresh')}
        </Button>
      </div>
      {currentNode && <nav aria-label={t('nodes.details.tabsTitle')} className="flex min-w-0 gap-1 overflow-x-auto border-b">
        {NODE_PRIMARY_TABS.filter(tab => tab !== 'operations' || currentNode.status === 'approved' || canManageRegistration).map(tab => {
          const destination = tab === 'operations' && currentNode.status === 'approved' ? 'cores' : tab
          return <NodeNavigationLink key={tab} to={nodeTabPath(destination, returnStatus)} current={primaryNodeTab(detailTab) === tab}>
            {tab === 'operations' ? t('nodes.workspace.settings') : t('nodes.details.tabs.' + tab)}
          </NodeNavigationLink>
        })}
      </nav>}
    </header>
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
  const connection = observedWssPresence(node.node_uuid, wssCheckedAt, observations)
  return (
    <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={connection === 'recent' ? 'green' : 'outline'}>
          {t('nodes.workspace.connectionLabel')}: {t('nodes.workspace.connection.' + connection)}
        </Badge>
        {node.status !== 'approved' && <Badge variant={node.status === 'pending' ? 'yellow' : 'red'}>
          {t('serverInfo.' + node.status)}
        </Badge>}
        {wssCheckedAt !== null && <span className="text-xs text-muted-foreground">{t('nodes.workspace.checkedAt')}: {new Date(wssCheckedAt).toLocaleTimeString()}</span>}
      </div>
      {canApprove && !(node.node_uuid in nameEditors) && <Button size="sm" variant="outline"
        onClick={() => setNameEditor(node.node_uuid, node.display_name)}>{t('nodes.registryOverview.rename')}</Button>}
    </div>
    {canApprove && node.node_uuid in nameEditors && (
      <div className="flex flex-wrap gap-2">
        <Input aria-label={t('nodes.details.nodeName')} value={nameEditors[node.node_uuid]}
          maxLength={128} className="max-w-xs"
          onChange={event => setNameEditor(node.node_uuid, event.target.value)} />
        <Button size="sm" disabled={renameBusy !== null}
          onClick={() => void renameNode(node.node_uuid)}>{t('nodes.details.saveName')}</Button>
        <Button size="sm" variant="outline" disabled={renameBusy !== null}
          onClick={() => clearNameEditor(node.node_uuid)}>
          {t('nodes.blazecore.cancel')}
        </Button>
      </div>
    )}

    <section aria-label={t('nodes.workspace.serverInfo')}>
      <Card>
        <CardContent className="p-4">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 lg:grid-cols-5">
            {[
              [t('serverInfo.external'), nodeAddresses(node).external.join(' · ') || '—'],
              [t('serverInfo.internal'), nodeAddresses(node).internal.join(' · ') || '—'],
              [t('nodes.workspace.cpu'), node.machine_metrics?.cpu_logical_count ?? '—'],
              [t('nodes.workspace.memory'), node.machine_metrics ? (node.machine_metrics.memory_total_bytes / 1024 ** 3).toFixed(1) + ' GiB' : '—'],
              [t('nodes.workspace.load'), node.machine_metrics?.load_1.toFixed(2) ?? '—'],
            ].map(([label, value]) => <div key={label} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-1 break-all text-sm font-medium tabular-nums">{value}</dd>
            </div>)}
          </dl>
        </CardContent>
      </Card>
    </section>
    </>
  )
}

export function NodeRegistryDiagnostics({ node, canReadEvents, t, wssCheckedAt, observations }: Observation & { node: NodeRegistration; canReadEvents: boolean; t: RegistryTranslate }) {
  return (
    <>
    <NodeControlEvents key={node.node_uuid} nodeUuid={node.node_uuid} allowed={canReadEvents} />
    <Card className="min-w-0">
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" className="group w-full justify-between px-4">
            {t('nodes.technicalDetails')}
            <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="overflow-hidden border-t">
          <Table><TableBody>
            {[
              ['UUID', node.node_uuid],
              [t('nodes.workspace.registration'), t('serverInfo.' + node.status)],
              [t('nodes.workspace.registrationMode'), t(node.connection_mode === 'classic' ? 'serverInfo.modeClassic' : 'serverInfo.modeDiscovery')],
              [t('nodes.lastSeen'), node.last_seen_at ? new Date(node.last_seen_at).toLocaleString() : '—'],
              [t('serverInfo.node'), releaseLabel(node.node_version) ?? '—'],
              [t('serverInfo.agent'), releaseLabel(node.machine_metrics?.agent_version) ?? '—'],
              ['WSS', t('nodes.workspace.connection.' + observedWssPresence(node.node_uuid, wssCheckedAt, observations))],
              [t('nodes.workspace.checkedAt'), wssCheckedAt !== null ? new Date(wssCheckedAt).toLocaleString() : '—'],
              [t('nodes.connectionAddress'), node.observed_ip ?? '—'],
              [t('serverInfo.external'), nodeAddresses(node).external.join(' · ') || '—'],
              [t('serverInfo.internal'), nodeAddresses(node).internal.join(' · ') || '—'],
              [t('nodes.capabilities'), node.capabilities?.join(', ') || '—'],
              ['OS', node.machine_metrics ? node.machine_metrics.os + '/' + node.machine_metrics.arch : '—'],
            ].map(([label, value]) => <TableRow key={label}><TableCell className="w-[32%] py-1.5 text-xs text-muted-foreground">{label}</TableCell><TableCell className="break-all py-1.5 text-xs">{value}</TableCell></TableRow>)}
          </TableBody></Table>
        </CollapsibleContent>
      </Collapsible>
    </Card>
    </>
  )
}

const registrySettingsTitle = {
  cores: 'nodes.workspace.cores',
  'core-versions': 'nodeCoreVersions.title',
  'core-logs': 'runtime.logs',
  operations: 'nodes.details.registrationAccess',
} as const
type SettingsBracket = keyof typeof registrySettingsTitle

type SettingsNavigationProps = Pick<RegistryHeaderProps, 'detailTab' | 'returnStatus' | 't'> & {
  node: NodeRegistration; canApprove: boolean; canSync: boolean; canReadEvents: boolean
}

function visibleNodeSettings({ node, canApprove, canSync, canReadEvents }: SettingsNavigationProps): SettingsBracket[] {
  const hasRegistrationActions = (canApprove && node.status !== 'revoked') || canSync
  if (node.status !== 'approved') return hasRegistrationActions ? ['operations'] : []
  const tabs: SettingsBracket[] = ['cores', 'core-versions']
  if (canReadEvents) tabs.push('core-logs')
  if (hasRegistrationActions) tabs.push('operations')
  return tabs
}

function CoreConfigurationNavigation({ detailTab, returnStatus, t }: SettingsNavigationProps) {
  if (detailTab !== 'xray' && detailTab !== 'blazecore' && detailTab !== 'tls') return null
  return <div className="flex flex-wrap items-center gap-3">
    <h2 className="text-base font-semibold">{detailTab === 'blazecore' ? 'BlazeCore' : 'Xray'}</h2>
    <Button asChild size="sm" variant="link" className="h-auto p-0">
      <Link to={nodeTabPath('core-versions', returnStatus, detailTab === 'blazecore' ? 'blazecore' : 'xray')}>{t('nodeCoreVersions.title')}</Link>
    </Button>
    {detailTab !== 'blazecore' && <Button asChild size="sm" variant="link" className="h-auto p-0">
      <Link to={nodeTabPath(detailTab === 'tls' ? 'xray' : 'tls', returnStatus)}>
        {detailTab === 'tls' ? t('nodes.workspace.coreConfiguration') : t('nodes.details.tabs.tls')}
      </Link>
    </Button>}
  </div>
}

export function NodeRegistrySubNavigation(props: SettingsNavigationProps) {
  const { detailTab, returnStatus, t } = props
  if (primaryNodeTab(detailTab) !== 'operations') return null
  const sections = visibleNodeSettings(props)
  const selected = ['xray', 'blazecore', 'tls'].includes(detailTab) ? 'cores' : detailTab
  return <>
    {sections.length > 0 && <nav aria-label={t('nodes.workspace.settings')} className="flex min-w-0 gap-1 overflow-x-auto border-b">
      {sections.map(tab => <NodeNavigationLink key={tab} to={nodeTabPath(tab, returnStatus)} current={tab === selected}>
        {t(registrySettingsTitle[tab])}
      </NodeNavigationLink>)}
    </nav>}
    <CoreConfigurationNavigation {...props} />
  </>
}

export function NodeRegistryStatusNotes({ detailTab, node, t, canManageXray }: Pick<NodeRegistryAccess, 'canManageXray'> & { detailTab: RegistryPanelTab; node: NodeRegistration; t: RegistryTranslate }) {
  return (
    <>
    {detailTab !== 'overview' && node.status !== 'approved' && <p role="status" className="text-sm text-muted-foreground">
      {t('nodes.details.notApproved')}
    </p>}
    {isRegistryXrayTab(detailTab) && node.status === 'approved' &&
      (!canManageXray || !nodeSupportsCore(node, 'xray')) && <p role="status" className="text-sm text-muted-foreground">
        {t('nodes.details.xrayUnavailable')}
      </p>}
    {detailTab === 'blazecore' && node.status === 'approved' && !nodeSupportsCore(node, 'blazecore') &&
      <p role="status" className="text-sm text-muted-foreground">{t('nodes.details.blazeUnavailable')}</p>}
    </>
  )
}

export function RevokeNodeRegistration({ node, actions, t }: { node: NodeRegistration; actions: NodeRegistrationActions; t: RegistryTranslate }) {
  const { loading, decide } = actions
  return (
    <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="outline" className="text-destructive" size="sm" disabled={loading}>{t('nodes.details.revoke')}</Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('nodes.details.revokeTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('nodes.details.revokeDescription')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('nodes.blazecore.cancel')}</AlertDialogCancel>
            <AlertDialogAction disabled={loading} onClick={() => void decide(node.node_uuid, 'revoke')}>{t('nodes.details.revokeAction')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
