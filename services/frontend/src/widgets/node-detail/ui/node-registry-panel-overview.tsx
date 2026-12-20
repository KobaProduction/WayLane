import { PowerStatus } from '@/features/manage-server-runtime'
import { SectionLinks } from '@/shared/ui/section-links'
import { useState, type ReactNode } from 'react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/shared/ui/tooltip'
import type { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { NODE_CORES, nodeAddresses, type ServerAssignment, observedWssPresence, type NodeRegistration, type NodeWssObservation } from '@/entities/node'
import { Button } from '@/shared/ui/button'
import { Card, CardContent } from '@/shared/ui/card'
import { cn } from '@/shared/lib/utils'
import { Activity, Globe2, LayoutDashboard, Logs, Network, Pencil, RefreshCw, Unplug, PowerOff, TriangleAlert } from 'lucide-react'
import { Input } from '@/shared/ui/input'
import { Badge } from '@/shared/ui/badge'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/shared/ui/alert-dialog'
import type { NodeRenaming, NodeRegistrationActions, RegistryPanelTab, RegistryReturnStatus } from './node-registry-panel-state'

export type RegistryTranslate = ReturnType<typeof useTranslation>['t']
type Observation = { wssCheckedAt: number | null; observations: NodeWssObservation[] | null }

type RegistryHeaderProps = Observation & {
  currentNode?: NodeRegistration
  active?: ServerAssignment
  returnUrl: string
  t: RegistryTranslate
  detailTab: RegistryPanelTab
  returnStatus: RegistryReturnStatus
  loading: boolean
  renaming?: NodeRenaming
  canReadEvents: boolean
  canReadCoreLogs: boolean
  refresh: () => Promise<void>
}

function nodeTabPath(tab: RegistryPanelTab, returnStatus: RegistryReturnStatus) {
  const params = new URLSearchParams({ tab })
  if (returnStatus !== 'all') params.set('returnStatus', returnStatus)
  return '?' + params.toString()
}

function NodeTabs({ detailTab, returnStatus, t, canReadCoreLogs, canReadEvents }: RegistryHeaderProps) {
  const stream = detailTab === 'core-logs'
  const events = detailTab === 'events'
  return <SectionLinks label={t('nodes.details.tabsTitle')} items={[
    { to: nodeTabPath('overview', returnStatus), label: t('nodes.details.tabs.overview'), icon: LayoutDashboard, active: !stream && !events, visible: true },
    { to: nodeTabPath('core-logs', returnStatus), label: t('runtime.logs'), icon: Logs, active: stream, visible: canReadCoreLogs },
    { to: nodeTabPath('events', returnStatus), label: t('runtime.history'), icon: Activity, active: events, visible: canReadEvents },
  ]} />
}

function ConnectionStatus({ currentNode, wssCheckedAt, observations, t }: RegistryHeaderProps) {
  if (!currentNode) return null
  if (currentNode.status !== 'approved') return <Badge variant={currentNode.status === 'pending' ? 'yellow' : 'red'}>
    {t('serverInfo.' + currentNode.status)}
  </Badge>
  const connection = observedWssPresence(currentNode.node_uuid, wssCheckedAt, observations)
  return <span role="status" className={cn('inline-flex items-center gap-1.5 whitespace-nowrap px-3 text-xs font-medium', {
    recent: 'text-emerald-700 dark:text-emerald-400',
    stale: 'text-destructive', unknown: 'text-muted-foreground',
  }[connection])}>
    <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
    {t('nodes.workspace.connection.' + connection)}
  </span>
}

function NodeRefresh({ refresh, loading, t }: RegistryHeaderProps) {
  const [busy, setBusy] = useState(false)
  const label = t('nodes.workspace.refresh')
  async function reload() {
    setBusy(true)
    try { await refresh() } finally { setBusy(false) }
  }
  return <TooltipProvider delayDuration={250}>
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="size-8 rounded-md text-muted-foreground hover:text-foreground" aria-label={label}
          aria-busy={busy} onClick={() => void reload()} disabled={loading || busy}>
          <RefreshCw className={cn('size-4', busy && 'motion-safe:animate-spin')} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  </TooltipProvider>
}

function RunningCore({ row, t }: { row: ServerAssignment; t: RegistryTranslate }) {
  const name = NODE_CORES.find(core => core.id === row.engine)?.name
  const disabled = row.runtime_status === 'disabled'
  const state = t(disabled ? 'power.disabled' : 'runtime.running')
  return <TooltipProvider delayDuration={250}>
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="inline-flex items-center gap-1.5 whitespace-nowrap px-2 text-sm sm:px-3">
          {disabled ? <PowerOff aria-hidden="true" className="size-4 text-muted-foreground" />
            : <Activity aria-hidden="true" className="size-4 text-emerald-600 dark:text-emerald-400" />}
          <span className={cn('inline-flex items-center gap-x-1.5', disabled && 'max-sm:grid max-sm:grid-cols-[auto_auto]')}>
            <span className="font-medium">{name}</span>
            <span className="tabular-nums text-muted-foreground" dir="ltr">{row.core_version}</span>
            <span className={disabled ? 'text-xs text-muted-foreground max-sm:col-span-2' : 'sr-only'}>{state}</span>
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">{name} · {state}</TooltipContent>
    </Tooltip>
  </TooltipProvider>
}

export function NodeRegistryHeader(props: RegistryHeaderProps) {
  const { currentNode, returnUrl, t, detailTab, renaming } = props
  const overview = detailTab !== 'core-logs' && detailTab !== 'events'
  return <header className="mb-4 space-y-2">
    <Link className="text-sm text-primary hover:underline" to={returnUrl}>{t('nodes.details.back')}</Link>
    <div className="flex flex-wrap items-center gap-2">
      {overview && currentNode && renaming ? <NodeNameSettings node={currentNode} t={t} renaming={renaming} />
        : <h1 className="me-auto break-words text-xl font-semibold">{currentNode?.display_name ?? t('nodes.details.title')}</h1>}
      <div className="ms-auto flex max-w-full flex-wrap items-center justify-between gap-y-1 rounded-xl border bg-muted/30 p-1 max-sm:min-h-12 max-sm:w-full">
        {props.active && <RunningCore row={props.active} t={t} />}
        <div className={cn('flex items-center', props.active && 'sm:border-s')}>
          <ConnectionStatus {...props} />
          {overview && <div className="border-s ps-1"><NodeRefresh {...props} /></div>}
        </div>
      </div>
    </div>
    {currentNode && <NodeTabs {...props} />}
  </header>
}

type RegistryOverviewProps = { node: NodeRegistration; t: RegistryTranslate; actions?: ReactNode; children?: ReactNode }

function AddressList({ addresses }: { addresses: string[] }) {
  if (!addresses.length) return <span className="text-muted-foreground">—</span>
  return <ul dir="ltr" className="divide-y font-mono text-sm tabular-nums">
    {addresses.map(ip => <li key={ip} className="break-all py-1.5 first:pt-0 last:pb-0">{ip}</li>)}
  </ul>
}

function AddressCard({ title, addresses, internal }: { title: string; addresses: string[]; internal?: boolean }) {
  const Icon = internal ? Network : Globe2
  return <Card role="region" aria-label={title} className={cn('min-w-0', internal && 'md:col-start-2 md:row-span-2 md:row-start-1')}>
    <CardContent className="space-y-3 p-4">
      <h2 className="flex items-center gap-2 text-sm font-medium">
        <Icon className="size-4 text-muted-foreground" aria-hidden="true" />{title}
      </h2>
      <AddressList addresses={addresses} />
    </CardContent>
  </Card>
}

function ServerInfo({ node, t }: Pick<RegistryOverviewProps, 'node' | 't'>) {
  const { external, internal } = nodeAddresses(node)
  const metrics = node.machine_metrics
  const stats = [
    [t('nodes.workspace.cpu'), metrics?.cpu_logical_count ?? '—'],
    [t('nodes.workspace.memory'), metrics ? (metrics.memory_total_bytes / 1024 ** 3).toFixed(1) + ' GiB' : '—'],
    [t('nodes.workspace.load'), metrics?.load_1.toFixed(2) ?? '—'],
  ]
  return <section aria-label={t('nodes.workspace.serverInfo')} className="grid gap-3 md:grid-cols-2">
    <AddressCard title={t('serverInfo.external')} addresses={external} />
    <AddressCard title={t('serverInfo.internal')} addresses={internal} internal />
    <Card className="min-w-0">
      <CardContent className="p-4">
        <dl className="grid grid-cols-3 gap-x-3 gap-y-1">{stats.map(([label, value]) => <div key={label} className="row-span-2 grid grid-rows-subgrid">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-sm font-medium tabular-nums">{value}</dd>
        </div>)}</dl>
      </CardContent>
    </Card>
  </section>
}

export function NodeActionBar({ children }: { children: ReactNode }) {
  return <div className="grid auto-cols-fr grid-flow-col gap-2 empty:hidden sm:gap-3 [&>button]:h-10 [&>button]:min-w-0 [&>button]:px-2 max-sm:[&>button]:h-auto max-sm:[&>button]:min-h-18 max-sm:[&>button>svg]:size-4 max-sm:[&>button]:flex-col max-sm:[&>button]:gap-1 max-sm:[&>button]:whitespace-normal max-sm:[&>button]:px-1 max-sm:[&>button]:py-2 max-sm:[&>button]:text-xs max-[350px]:[&>button]:text-[0.6875rem]">
    {children}
  </div>
}

export function NodeRegistryOverview({ node, t, actions, children }: RegistryOverviewProps) {
  return <div className="min-w-0 space-y-4">
    {actions && <NodeActionBar>{actions}</NodeActionBar>}
    {children}
    {node.status === 'approved' && <PowerStatus uuid={node.node_uuid} />}
    <ServerInfo node={node} t={t} />
  </div>
}

function NodeNameSettings({ node, t, renaming }: Pick<RegistryOverviewProps, 'node' | 't'> & { renaming: NodeRenaming }) {
  const { nameEditors, renameBusy, setNameEditor, clearNameEditor, renameNode } = renaming
  const id = node.node_uuid
  if (!(id in nameEditors)) return <div className="flex min-w-0 items-center gap-1">
    <h1 className="break-all text-xl font-semibold tracking-tight sm:text-2xl">{node.display_name}</h1>
    <Button size="icon" variant="ghost" aria-label={t('nodes.registryOverview.rename')}
      onClick={() => setNameEditor(id, node.display_name)}><Pencil className="size-4" /></Button>
  </div>
  return <form className="me-auto flex min-w-0 flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void renameNode(id) }}>
    <Input aria-label={t('nodes.details.nodeName')} value={nameEditors[id]} maxLength={128} className="max-w-xs"
      onChange={event => setNameEditor(id, event.target.value)} />
    <Button type="submit" size="sm" disabled={renameBusy !== null}>{t('nodes.details.saveName')}</Button>
    <Button type="button" size="sm" variant="outline" disabled={renameBusy !== null}
      onClick={() => clearNameEditor(id)}>{t('nodes.blazecore.cancel')}</Button>
  </form>
}

export function RevokeNodeRegistration({ node, actions, t }: { node: NodeRegistration; actions: NodeRegistrationActions; t: RegistryTranslate }) {
  const { loading, decide } = actions
  return (
    <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="outline" size="sm" disabled={loading}>
            <Unplug className="size-4" />{t('nodes.details.revoke')}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <TriangleAlert aria-hidden="true" className="mb-1 size-6 text-destructive" />
            <AlertDialogTitle className="break-words">{t('nodes.details.revokeTitle', { name: node.display_name })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('nodes.details.revokeDescription')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('nodes.blazecore.cancel')}</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" disabled={loading} onClick={() => void decide(node.node_uuid, 'revoke')}>{t('nodes.details.revokeAction')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
    </AlertDialog>
  )
}
