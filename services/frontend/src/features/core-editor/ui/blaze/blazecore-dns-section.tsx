import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { Textarea } from '@/shared/ui/textarea'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { CoreEditorDataTable } from '../shared/core-editor-data-table'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { $fetch } from '@/shared/api/http'
import type { BlazeDnsChange } from '../../lib/blaze-document-draft'

export type NativeDnsListener = {
  scope?: boolean
  name: string
  protocol: string
  configured: boolean
  server_count: number | null
  editable: boolean
}
export type NativeDnsSnapshot = { revision: number; scopes?: NativeDnsListener[]; listeners: NativeDnsListener[] }

type Translate = (key: string, values?: Record<string, string | number>) => string

function useSavedDns(configId: string, revision: number) {
  const [saved, setSaved] = useState<NativeDnsSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const request = useRef(0)
  const refresh = useCallback(async () => {
    const current = ++request.current
    setLoading(true)
    setError(false)
    try {
      const result = await $fetch<NativeDnsSnapshot>(`/api/core-configurations/blazecore/${configId}/dns`, { retry: 0 })
      if (current === request.current) setSaved(result)
    } catch { if (current === request.current) { setSaved(null); setError(true) } }
    finally { if (current === request.current) setLoading(false) }
  }, [configId])
  useEffect(() => { void refresh(); return () => { request.current += 1 } }, [refresh, revision])
  return { saved, loading, error, refresh }
}

function resolverAddress(value: string) {
  if (value.includes('://') || value === 'system' || /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(value)) return value
  const ip = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value
  return ip.includes(':') ? `udp://[${ip}]:53` : `udp://${ip}:53`
}

function parseDnsServers(addresses: string[]) {
  if (addresses.length < 1 || addresses.length > 16) return null
  const converted = addresses.map(resolverAddress)
  return new Set(converted).size === converted.length ? converted : null
}

function dnsColumns(tr: Translate): ColumnDef<NativeDnsListener, unknown>[] {
  return [
    { accessorKey: 'name', header: tr('nativeDnsListener'), cell: ({ row }) => <span className="break-all font-medium">{row.original.name || tr('dnsDefault')}</span> },
    { accessorKey: 'protocol', header: tr('routeProtocol'), cell: ({ row }) => <Badge variant="outline">{row.original.protocol.toUpperCase()}</Badge> },
    { id: 'status', header: tr('nativeDnsStatus'), cell: ({ row }) =>
      <span>{row.original.configured ? row.original.server_count === null ? tr('nativeDnsUnknown') :
        tr('nativeDnsCount', { count: row.original.server_count }) : tr('nativeDnsInherited')}</span> },
  ]
}

function dnsGroupNameAvailable(groupName: string, snapshot: NativeDnsSnapshot | null) {
  return /^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/.test(groupName) && !snapshot?.scopes?.some(item => item.name === groupName)
}

type EditorProps = {
  editing: NativeDnsListener; ready: boolean; newGroup: boolean; groupName: string; snapshot: NativeDnsSnapshot | null;
  pending: boolean; dnsInput: string; addressCount: number; parsed: string[] | null; tr: Translate;
  setGroupName: (value: string) => void; setDnsInput: (value: string) => void; onClose: () => void;
  stage: (change: BlazeDnsChange) => Promise<void>;
}

function DNSResolversDialog(props: EditorProps) {
  const { editing, ready, newGroup, groupName, snapshot, pending, dnsInput, addressCount, parsed, tr, setGroupName, setDnsInput, onClose, stage } = props
  const submitReady = ready && !!parsed && (!newGroup || dnsGroupNameAvailable(groupName, snapshot))
  function confirm() {
    if (!parsed) return
    const operation = editing.scope ? 'scope_dns_set' : 'listener_dns_set'
    void stage({ operation, name: newGroup ? groupName : editing.name, servers: parsed })
  }
  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !pending) { onClose() } }}
      title={newGroup ? tr('dnsGroupAdd') : tr('nativeDnsEditTitle', { name: editing.name || tr('dnsDefault') })}
      description={tr('nativeDnsWriteOnly')} showDescription size="md" inlinePersistValidation={false}
      initialData="" getCurrentData={() => dnsInput}
      footerExtra={<Button type="button" size="sm" disabled={!submitReady}
        onClick={confirm}>
        {pending ? tr('groupSaving') : tr('draftStage')}
      </Button>}>
      {newGroup && <label className="mb-3 block text-sm">{tr('outboundName')}
        <input className="block w-full rounded-md border bg-background p-2" value={groupName} dir="ltr"
          onChange={event => setGroupName(event.target.value)} maxLength={63} /></label>}
      <div className="mb-2 flex flex-wrap gap-1">{snapshot?.scopes?.filter(item => item.name && item.name !== editing.name).map(group =>
        <Button type="button" key={group.name} variant="outline" size="sm" onClick={() => setDnsInput(group.name)}>{group.name}</Button>)}</div>
      <label className="block space-y-2 text-sm"><span>{tr('nativeDnsServers')}</span>
        <Textarea aria-label={tr('nativeDnsServers')} dir="ltr" value={dnsInput}
          rows={6} disabled={pending} placeholder={'1.1.1.1\n2606:4700:4700::1111'}
          onChange={event => setDnsInput(event.target.value)} />
      </label>
      <p className="mt-2 text-xs text-muted-foreground">{tr('nativeDnsFormatHint')}</p>
      {addressCount > 16 && <p role="alert" className="text-xs text-destructive">{tr('nativeDnsTooMany')}</p>}
    </CoreEditorFormDialog>
}

function DNSRemoveDialog({ confirmRemove, pending, ready, tr, onClose, stage }: {
  confirmRemove: NativeDnsListener | null; pending: boolean; ready: boolean; tr: Translate;
  onClose: () => void; stage: (change: BlazeDnsChange) => Promise<void>;
}) {
  const { t } = useTranslation()
  return <AlertDialog open={confirmRemove !== null} onOpenChange={open => { if (!open && !pending) onClose() }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('nativeDnsRemove')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('nativeDnsRemoveConfirm')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={!ready || !confirmRemove} onClick={event => {
          event.preventDefault()
          if (confirmRemove) void stage({ operation: confirmRemove.scope ? 'scope_dns_remove' : 'listener_dns_remove', name: confirmRemove.name })
        }}>{tr('nativeDnsRemove')}</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
}

/** BlazeCore DNS is configured on each listener. Existing resolver IPs are write-only. */
export function BlazeCoreDnsSection({ configId, revision, canEdit, draftSnapshot, onStageDns, onDirtyChange }: {
  configId: string
  revision: number
  canEdit: boolean
  draftSnapshot: NativeDnsSnapshot | null
  onStageDns: (change: BlazeDnsChange) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
  const { saved, error, loading, refresh } = useSavedDns(configId, revision)
  const snapshot = draftSnapshot ?? saved
  const [editing, setEditing] = useState<NativeDnsListener | null>(null)
  const [newGroup, setNewGroup] = useState(false)
  const [groupName, setGroupName] = useState('')
  const [dnsInput, setDnsInput] = useState('')
  const [confirmRemove, setConfirmRemove] = useState<NativeDnsListener | null>(null)
  const [pending, setPending] = useState(false)
  const dirty = editing !== null && (dnsInput.trim().length > 0 || (newGroup && !!groupName))
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false) }, [dirty, onDirtyChange])
  const addresses = useMemo(() => dnsInput.split(/\r?\n/).map(item => item.trim()).filter(Boolean), [dnsInput])
  const parsed = useMemo(() => parseDnsServers(addresses), [addresses])
  const ready = canEdit && !pending && !!snapshot && snapshot.revision === revision && !loading && !error
  const columns = useMemo(() => dnsColumns(tr), [t])

  function openEditor(item: NativeDnsListener) {
    if (!ready || !item.editable) return
    setDnsInput('')
    setGroupName('')
    setNewGroup(false)
    setEditing(item)
  }

  async function stage(change: BlazeDnsChange) {
    if (!ready) return
    setPending(true)
    try {
      if (await onStageDns(change)) {
        toast.success(tr('draftStaged'))
        setEditing(null)
        setConfirmRemove(null)
        setDnsInput('')
      }
    } finally { setPending(false) }
  }

  return <section className="min-w-0 space-y-4" aria-label={tr('nativeDnsTitle')}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      {canEdit && <Button type="button" size="sm" disabled={!ready} onClick={() => {
        openEditor({ scope: true, name: '', protocol: 'group', configured: false, server_count: 0, editable: true })
        setNewGroup(true)
      }}>{tr('dnsGroupAdd')}</Button>}
      <Button type="button" size="sm" variant="outline" disabled={loading || pending}
        onClick={() => void refresh()}>
        <RefreshCw className="me-2 size-4" aria-hidden />{tr('routeReload')}
      </Button>
    </div>
    {loading && !draftSnapshot && <p role="status" className="text-sm text-muted-foreground">{tr('routeLoading')}</p>}
    {error && !draftSnapshot && <p role="alert" className="text-sm text-destructive">{tr('routeLoadError')}</p>}
    {snapshot && !loading && <CoreEditorDataTable data={[...(snapshot.scopes ?? []).map(item => ({ ...item, scope: true })), ...snapshot.listeners]} columns={columns}
      getRowId={row => (row.scope ? 'scope:' : 'listener:') + row.name} getSearchableText={row => `${row.name} ${row.protocol}`}
      enableSelection={false} onRowClick={openEditor}
      canEditRow={row => ready && row.editable}
      getRowActions={row => ready && row.editable ? [
        { key: 'configure-dns', label: tr('nativeDnsConfigure'), onSelect: () => openEditor(row) },
        ...(row.configured ? [{ key: 'remove-dns', label: tr('nativeDnsRemove'),
          onSelect: () => setConfirmRemove(row) }] : []),
      ] : []}
      searchPlaceholder={tr('routeSearch')} emptyLabel={tr('nativeDnsEmpty')} />}
    {snapshot?.listeners.some(row => !row.editable) && <p className="text-xs text-muted-foreground">{tr('nativeDnsReadOnly')}</p>}
    {snapshot?.revision !== undefined && snapshot.revision !== revision &&
      <p role="alert" className="text-xs text-destructive">{tr('outboundStale')}</p>}
    {editing && <DNSResolversDialog editing={editing} ready={ready} newGroup={newGroup} groupName={groupName}
      snapshot={snapshot} pending={pending} dnsInput={dnsInput} addressCount={addresses.length} parsed={parsed} tr={tr}
      setGroupName={setGroupName} setDnsInput={setDnsInput} onClose={() => { setEditing(null); setDnsInput('') }} stage={stage} />}
    <DNSRemoveDialog confirmRemove={confirmRemove} pending={pending} ready={ready} tr={tr}
      onClose={() => setConfirmRemove(null)} stage={stage} />
  </section>
}
