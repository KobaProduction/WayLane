import { RuntimeActions } from '@/features/manage-server-runtime'
import { useAdmin, hasPermission } from '@/entities/administrator'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Activity, Download, FileText, Gauge, Link2, MoreVertical, Package, Pencil, Server, Upload } from 'lucide-react'
import { nodeAddresses, releaseLabel, NODE_CORES, type NodeRegistration, type NodeTelemetrySummary, type ServerAssignment, type wssObservationState } from '@/entities/node'
import { coreConfigurationDocumentUrl } from '@/entities/core-config'
import { cn } from '@/shared/lib/utils'
import { formatBytes } from '@/shared/lib/formatByte'
import { Card } from '@/shared/ui/card'
import { Button } from '@/shared/ui/button'
import { Separator } from '@/shared/ui/separator'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'

export type ServerRow = {
  path: string
  node: NodeRegistration
  presence: ReturnType<typeof wssObservationState>
  assignments: ServerAssignment[]
  known: boolean
  observation?: NodeTelemetrySummary['nodes'][number]
}

type Props = { row: ServerRow }

function connectionColor({ node, presence }: ServerRow) {
  if (node.status === 'revoked') return 'bg-muted-foreground/40'
  if (node.status === 'pending') return 'bg-amber-500'
  return { recent: 'bg-green-500', stale: 'bg-destructive', unknown: 'bg-muted-foreground/40' }[presence]
}

export function Identity({ row, card }: Props & { card?: boolean }) {
  const { t } = useTranslation()
  const { node, path } = row
  const label = node.status === 'approved' ? t('nodes.workspace.connection.' + row.presence) : t('serverInfo.' + node.status)
  return <div className={cn('flex min-w-0 items-center gap-2', card && 'mb-0.5 gap-1.5')}>
    <span role="img" aria-label={label} title={label} className={cn('size-2 shrink-0 rounded-full', connectionColor(row))} />
    <Link className={cn('truncate font-medium', card && 'text-sm leading-tight font-semibold tracking-tight sm:text-base')}
      to={path} onClick={event => event.stopPropagation()}>{node.display_name}</Link>
  </div>
}

export function Addresses({ row }: Props) {
  const { t } = useTranslation()
  const { external } = nodeAddresses(row.node)
  return <dl className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-0.5 text-xs">
    <dt className="inline-flex items-center gap-1 text-muted-foreground">
      <Link2 className="size-3 opacity-70" />{t('serverInfo.external')}
    </dt>
    <dd className="min-w-0 break-all font-mono" dir="ltr">
      {external.length ? external.map(ip => <div key={ip}>{ip}</div>) : '—'}
    </dd>
  </dl>
}

export function Versions({ row, card }: Props & { card?: boolean }) {
  const { t } = useTranslation()
  const agent = releaseLabel(row.node.machine_metrics?.agent_version)
  return <div className={cn('flex min-w-0 flex-col gap-1 text-xs', card && 'mt-2 border-t pt-2')}>
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Server className="size-3 shrink-0 text-muted-foreground" />
      <span className="text-muted-foreground">{t('serverInfo.agent')}</span>
      <bdi className="break-all font-mono">{agent ?? '—'}</bdi>
    </span>
    {!row.assignments.length && <span className="inline-flex items-center gap-1.5 text-muted-foreground">
      <Package className="size-3" />{t(row.known ? 'runtime.absent' : 'serverInfo.unknown')}
    </span>}
    {row.assignments.map(item => <span key={item.engine} className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
      <Package className="size-3 shrink-0 text-muted-foreground" />
      <span className="text-muted-foreground">{t('nodes.workspace.core')}</span>
      <bdi className="font-medium">{NODE_CORES.find(core => core.id === item.engine)?.name} {releaseLabel(item.core_version ?? item.requested_version)}</bdi>
      {item.runtime_status !== 'running' && <span className={item.runtime_status === 'error' ? 'text-destructive' : 'text-muted-foreground'}>
        {t(item.runtime_status === 'disabled' ? 'power.disabled' : item.runtime_status === 'error' ? 'nodes.workspace.error' : 'serverCore.waiting')}
      </span>}
      {item.config_id && item.name && <Link className="truncate text-primary hover:underline" onClick={event => event.stopPropagation()}
        to={coreConfigurationDocumentUrl(item.config_id, item.engine)}>{item.name}</Link>}
    </span>)}
  </div>
}

export function Usage({ row, card }: Props & { card?: boolean }) {
  const up = Number(row.observation?.total_uplink ?? 0)
  const down = Number(row.observation?.total_downlink ?? 0)
  if (!(up + down > 0)) return card ? null : <span className="text-xs text-muted-foreground">-</span>
  return <>
    {card && <Separator className="my-1.5 opacity-50" />}
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] leading-4">
      <span dir="ltr" className="inline-flex items-center gap-0.5 font-semibold"><Gauge className="size-2.5" />{formatBytes(up + down)}</span>
      <span className="hidden h-3 w-px bg-border sm:inline-block" />
      {up > 0 && <span dir="ltr" className="inline-flex items-center gap-0.5 font-medium text-blue-500"><Upload className="size-2.5" />{formatBytes(up)}</span>}
      {down > 0 && <span dir="ltr" className="inline-flex items-center gap-0.5 font-medium text-emerald-500"><Download className="size-2.5" />{formatBytes(down)}</span>}
    </div>
  </>
}

export function NodeActions({ row }: Props) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const active = row.assignments[0]
  const tab = row.path + (row.path.includes('?') ? '&tab=' : '?tab=')
  return <div onClick={event => event.stopPropagation()}>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" aria-label={t('nodes.actions')} variant="ghost" size="icon" className="size-7 sm:size-8"><MoreVertical className="size-3.5 sm:size-4" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem asChild><Link to={row.path}><Pencil />{t('nodes.details.tabs.overview')}</Link></DropdownMenuItem>
        {row.node.status === 'approved' && <>
          {hasPermission(admin, 'nodes', 'logs') && hasPermission(admin, 'cores', 'read') && <DropdownMenuItem asChild><Link to={tab + 'core-logs'}><FileText />{t('runtime.logs')}</Link></DropdownMenuItem>}
          <RuntimeActions menu enableUrl={tab + 'overview'} node={row.node} row={active} />
        </>}
        {hasPermission(admin, 'nodes', 'logs') && <DropdownMenuItem asChild>
          <Link to={tab + 'events'}><Activity />{t('runtime.history')}</Link>
        </DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
}

type CardProps = Props & { selected?: boolean; selectionControl?: ReactNode; reorderControl?: ReactNode }

export function NodeCard({ row, selected, selectionControl, reorderControl }: CardProps) {
  const navigate = useNavigate()
  return <Card className={cn('group relative h-full cursor-pointer overflow-hidden border transition-colors hover:bg-accent', selected && 'border-primary/50 bg-accent/30')}
    onClick={event => {
      if ((event.target as Element).closest('details, button, a, [role=dialog], [role=alertdialog]')) return
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || window.getSelection()?.isCollapsed === false) return
      navigate(row.path)
    }}>
    <div className="flex items-start gap-3 p-3">
      {reorderControl}
      {selectionControl && <div className="pt-1">{selectionControl}</div>}
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2"><Identity row={row} card /><NodeActions row={row} /></div>
        <div className="mb-2 space-y-1.5">
          <div onClick={event => event.stopPropagation()}><Addresses row={row} /></div>
          <Versions row={row} card />
        </div>
        <Usage row={row} card />
      </div>
    </div>
  </Card>
}
