
import { AlertDialog, AlertDialogAction,AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/shared/ui/card'
import { Label } from '@/shared/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { CoreEditorDataTable } from '../shared/core-editor-data-table'
import { DnsHostDialog, DnsServerDialog } from './xray-dns-dialogs'
import { QUERY_STRATEGY_OPTIONS, useXrayDnsEditor, type DnsServerEntry, type QueryStrategy, type XrayDnsEditor, type XrayDnsSectionProps } from '../../model/use-xray-dns-editor'
import { cn } from '@/shared/lib/utils'
import useDirDetection from '@/shared/lib/use-dir-detection'
import type { ColumnDef } from '@tanstack/react-table'
import { Globe, Pencil, Plus, Trash2 } from 'lucide-react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

function serverAddress(v: DnsServerEntry): string {
  return typeof v === 'string' ? v : (v.address ?? '')
}

function serverPortDisplay(v: DnsServerEntry): string {
  if (typeof v === 'string') return ''
  return v.port !== undefined && v.port !== null ? String(v.port) : ''
}

function serverDomainsSummary(v: DnsServerEntry): string {
  if (typeof v === 'string') return ''
  const d = v.domains ?? []
  if (d.length === 0) return ''
  if (d.length <= 2) return d.join(', ')
  return `${d.slice(0, 2).join(', ')} (+${d.length - 2})`
}

function serverStrategyDisplay(v: DnsServerEntry): string {
  if (typeof v === 'string') return ''
  return v.queryStrategy ?? ''
}

function serverSearchHaystack(v: DnsServerEntry): string {
  if (typeof v === 'string') return v
  const parts: string[] = [v.address ?? '', v.port !== undefined ? String(v.port) : '', v.tag ?? '', v.queryStrategy ?? '', ...(v.domains ?? []), ...(v.expectedIPs ?? [])]
  try {
    parts.push(JSON.stringify(v))
  } catch {
    /* ignore */
  }
  return parts.join(' ')
}

type DnsPart = { editor: XrayDnsEditor }
type Text = ReturnType<typeof useTranslation>['t']
type ServerColumn = ColumnDef<DnsServerEntry, unknown>

function serverIdentityColumns(t: Text): ServerColumn[] {
  return [
    { id: 'index', header: '#', cell: ({ row }) => row.index + 1 },
      {
        id: 'address',
        header: () => t('coreEditor.dns.server.address', { defaultValue: 'Address' }),
        cell: ({ row }) => <span className="text-xs break-all">{serverAddress(row.original) || '—'}</span>,
      },
      {
        id: 'port',
        header: () => t('coreEditor.dns.server.port', { defaultValue: 'Port' }),
        cell: ({ row }) => <span className="text-xs">{serverPortDisplay(row.original) || '—'}</span>,
      },
  ]
}

function DnsDomainsSummary({ entry }: { entry: DnsServerEntry }) {
  const summary = serverDomainsSummary(entry)
  return <span className="line-clamp-2 max-w-56 min-w-0 text-xs" title={summary || undefined}>{summary || '—'}</span>
}

function serverModeColumns(t: Text): ServerColumn[] {
  return [
    {
      id: 'domains',
      header: () => t('coreEditor.dns.server.domains', { defaultValue: 'Domains' }),
      cell: ({ row }) => <DnsDomainsSummary entry={row.original} />,
    },
      {
        id: 'strategy',
        header: () => t('coreEditor.dns.server.queryStrategy', { defaultValue: 'Strategy' }),
        cell: ({ row }) => <span className="text-xs">{serverStrategyDisplay(row.original) || '—'}</span>,
      },
  ]
}

function EnableDns({ editor }: DnsPart) {
  const { t } = useTranslation()
  const { enabled, setEnabled } = editor
  return (
    <Card>
      <CardContent className="flex items-start justify-between gap-4 py-4">
        <div className="space-y-1">
          <Label className="text-sm font-medium">{t('coreEditor.dns.enable', { defaultValue: 'Enable DNS' })}</Label>
          <p className="text-muted-foreground text-xs">{t('coreEditor.dns.enableHint', { defaultValue: 'Enable built-in DNS server.' })}</p>
        </div>
        <Switch checked={enabled} onCheckedChange={setEnabled} aria-label={t('coreEditor.dns.enable', { defaultValue: 'Enable DNS' })} />
      </CardContent>
    </Card>
  )
}

function DnsGlobalOptions({ editor }: DnsPart) {
  const { t } = useTranslation()
  const { dns, patchDns } = editor
  const queryStrategyValue: QueryStrategy | '__inherit' = (dns?.queryStrategy as QueryStrategy | undefined) ?? '__inherit'
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium">{t('coreEditor.dns.globalTitle', { defaultValue: 'Global settings' })}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-5 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2 sm:col-span-2">
          <Label className="text-xs font-medium">{t('coreEditor.dns.queryStrategy', { defaultValue: 'Query Strategy' })}</Label>
          <Select
            value={queryStrategyValue}
            onValueChange={v => {
              if (v === '__inherit') {
                patchDns({ queryStrategy: undefined })
                return
              }
              patchDns({ queryStrategy: v as QueryStrategy })
            }}
          >
            <SelectTrigger className="h-10" dir="ltr">
              <SelectValue placeholder={t('coreEditor.dns.queryStrategyPlaceholder', { defaultValue: 'Default (UseIP)' })} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__inherit">{t('coreEditor.dns.queryStrategyDefault', { defaultValue: 'Default (UseIP)' })}</SelectItem>
              {QUERY_STRATEGY_OPTIONS.map(opt => (
                <SelectItem key={opt} value={opt}>
                  {opt}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs">
            {t('coreEditor.dns.queryStrategyHint', {
              defaultValue: 'Overall strategy to resolve domain names.',
            })}
          </p>
        </div>

        <div className="flex items-start justify-between gap-3 rounded-md border p-3 sm:col-span-1">
          <div className="min-w-0 space-y-1">
            <Label className="text-xs font-medium">{t('coreEditor.dns.disableCache', { defaultValue: 'Disable cache' })}</Label>
            <p className="text-muted-foreground text-[11px]">{t('coreEditor.dns.disableCacheHint', { defaultValue: 'Disables DNS caching.' })}</p>
          </div>
          <Switch
            checked={dns?.disableCache === true}
            onCheckedChange={v => patchDns({ disableCache: v || undefined })}
            aria-label={t('coreEditor.dns.disableCache', { defaultValue: 'Disable cache' })}
          />
        </div>

        <div className="flex items-start justify-between gap-3 rounded-md border p-3 sm:col-span-1">
          <div className="min-w-0 space-y-1">
            <Label className="text-xs font-medium">{t('coreEditor.dns.disableFallback', { defaultValue: 'Disable fallback' })}</Label>
            <p className="text-muted-foreground text-[11px]">{t('coreEditor.dns.disableFallbackHint', { defaultValue: 'Disables fallback DNS queries.' })}</p>
          </div>
          <Switch
            checked={dns?.disableFallback === true}
            onCheckedChange={v => patchDns({ disableFallback: v || undefined })}
            aria-label={t('coreEditor.dns.disableFallback', { defaultValue: 'Disable fallback' })}
          />
        </div>
      </CardContent>
    </Card>
  )
}

function DnsServers({ editor }: DnsPart) {
  const { t } = useTranslation()
  const { servers, server } = editor
  const serverColumns = useMemo(() => [...serverIdentityColumns(t), ...serverModeColumns(t)], [t])
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3 pb-3">
        <CardTitle className="flex items-center gap-2 text-sm font-medium">
          <Globe className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
          {t('coreEditor.dns.serversTitle', { defaultValue: 'Servers' })}
        </CardTitle>
        <Button type="button" size="sm" variant="outline" onClick={server.addServer}>
          <Plus className="h-4 w-4" />
          <span className="ms-1">{t('coreEditor.dns.addServer', { defaultValue: 'Add server' })}</span>
        </Button>
      </CardHeader>
      <CardContent>
        <CoreEditorDataTable
          columns={serverColumns}
          data={servers}
          validationCollection="dns/servers"
          getSearchableText={serverSearchHaystack}
          searchPlaceholder={t('coreEditor.dns.serverSearchPlaceholder', {
            defaultValue: 'Search by address, tag, domain, strategy…',
          })}
          bulkDeleteTitle={t('coreEditor.dns.serverBulkDeleteTitle', {
            defaultValue: 'Remove selected DNS servers',
          })}
          emptyLabel={t('coreEditor.dns.emptyServers', { defaultValue: 'No DNS servers' })}
          getRowId={(_, i) => String(i)}
          onRowClick={(_server, index) => server.editServer(index)}
          onRemoveRow={server.removeServer}
          onBulkRemove={server.bulkRemoveServers}
          enableReorder
          onReorder={server.reorderServers}
        />
      </CardContent>
    </Card>
  )
}

function DnsHosts({ editor }: DnsPart) {
  const { t } = useTranslation()
  const { hostsList, host } = editor
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3 pb-3">
        <CardTitle className="text-sm font-medium">{t('coreEditor.dns.hostsTitle', { defaultValue: 'Hosts' })}</CardTitle>
        <Button type="button" size="sm" variant="outline" onClick={host.addHost}>
          <Plus className="h-4 w-4" />
          <span className="ms-1">{t('coreEditor.dns.addHost', { defaultValue: 'Add host' })}</span>
        </Button>
      </CardHeader>
      <CardContent>
        {hostsList.length === 0 ? (
          <div className="text-muted-foreground rounded-md border px-4 py-8 text-center text-sm">{t('coreEditor.dns.emptyHosts', { defaultValue: 'No host mappings' })}</div>
        ) : (
          <ul className="divide-y rounded-md border">
            {hostsList.map(entry => (
              <li key={entry.domain} className={cn('flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between')}>
                <div className="min-w-0">
                  <div className="text-xs font-medium break-all">{entry.domain}</div>
                  <div className="text-muted-foreground text-[11px] break-all">{entry.addresses.join(', ')}</div>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <Button type="button" size="sm" variant="ghost" onClick={() => host.editHost(entry.domain)} title={t('edit')}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => host.removeHost(entry.domain)} title={t('delete')}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

function FinishCurrentServer({ editor }: DnsPart) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const { blockAddWhileDraftOpen, setBlockAddWhileDraftOpen } = editor.server
  return (
    <AlertDialog open={blockAddWhileDraftOpen} onOpenChange={setBlockAddWhileDraftOpen}>
      <AlertDialogContent dir={dir}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('coreEditor.dns.finishCurrentTitle', { defaultValue: 'Finish the current DNS server first' })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('coreEditor.dns.finishCurrentDescription', {
              defaultValue: 'Add it to the list, or close the dialog and discard the draft, before starting another DNS server.',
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

export function XrayDnsSection(props: XrayDnsSectionProps) {
  const editor = useXrayDnsEditor(props)
  if (!editor.profile) return null
  return (
    <div className="space-y-6">
      <EnableDns editor={editor} />
      {editor.enabled && <>
        <DnsGlobalOptions editor={editor} />
        <DnsServers editor={editor} />
        <DnsHosts editor={editor} />
      </>}
      <DnsServerDialog editor={editor} />
      <DnsHostDialog editor={editor} />
      <FinishCurrentServer editor={editor} />
    </div>
  )
}
