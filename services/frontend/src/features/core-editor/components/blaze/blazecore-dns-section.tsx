import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Textarea } from '@/components/ui/textarea'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { CoreEditorDataTable } from '@/features/core-editor/components/shared/core-editor-data-table'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import { $fetch } from '@/service/http'
import type { BlazeDnsChange } from '@/features/core-editor/kit/blaze-document-draft'

export type NativeDnsListener = {
  name: string
  protocol: string
  configured: boolean
  server_count: number | null
  editable: boolean
}
export type NativeDnsSnapshot = { revision: number; listeners: NativeDnsListener[] }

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
  const [saved, setSaved] = useState<NativeDnsSnapshot | null>(null)
  const snapshot = draftSnapshot ?? saved
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [editing, setEditing] = useState<NativeDnsListener | null>(null)
  const [dnsInput, setDnsInput] = useState('')
  const [confirmRemove, setConfirmRemove] = useState<NativeDnsListener | null>(null)
  const [pending, setPending] = useState(false)
  const request = useRef(0)
  const dirty = editing !== null && dnsInput.trim().length > 0
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false) }, [dirty, onDirtyChange])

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

  const addresses = useMemo(() => dnsInput.split(/\r?\n/).map(item => item.trim()).filter(Boolean), [dnsInput])
  const parsed = useMemo(() => {
    if (addresses.length < 1 || addresses.length > 16) return null
    const converted = addresses.map(value => {
      if (value.startsWith('udp://')) return value
      const ip = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value
      return ip.includes(':') ? `udp://[${ip}]:53` : `udp://${ip}:53`
    })
    return new Set(converted).size === converted.length ? converted : null
  }, [addresses])
  const ready = canEdit && !pending && !!snapshot && snapshot.revision === revision && !loading && !error
  const columns = useMemo((): ColumnDef<NativeDnsListener, unknown>[] => [
    { accessorKey: 'name', header: tr('nativeDnsListener'), cell: ({ row }) => <span className="break-all font-medium">{row.original.name}</span> },
    { accessorKey: 'protocol', header: tr('routeProtocol'), cell: ({ row }) => <Badge variant="outline">{row.original.protocol.toUpperCase()}</Badge> },
    { id: 'status', header: tr('nativeDnsStatus'), cell: ({ row }) =>
      <span>{row.original.configured ? row.original.server_count === null ? tr('nativeDnsUnknown') :
        tr('nativeDnsCount', { count: row.original.server_count }) : tr('nativeDnsInherited')}</span> },
  ], [t])

  function openEditor(item: NativeDnsListener) {
    if (!ready || !item.editable) return
    setDnsInput('')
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
      <div>
        <h2 className="text-base font-semibold">{tr('nativeDnsTitle')}</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">{tr('nativeDnsDescription')}</p>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={loading || pending}
        onClick={() => void refresh()}>
        <RefreshCw className="me-2 size-4" aria-hidden />{tr('routeReload')}
      </Button>
    </div>
    {loading && !draftSnapshot && <p role="status" className="text-sm text-muted-foreground">{tr('routeLoading')}</p>}
    {error && !draftSnapshot && <p role="alert" className="text-sm text-destructive">{tr('routeLoadError')}</p>}
    {snapshot && !loading && <CoreEditorDataTable data={snapshot.listeners} columns={columns}
      getRowId={row => row.name} getSearchableText={row => `${row.name} ${row.protocol}`}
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
    {editing && <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !pending) { setEditing(null); setDnsInput('') } }}
      title={tr('nativeDnsEditTitle', { name: editing.name })}
      description={tr('nativeDnsWriteOnly')} showDescription size="md" inlinePersistValidation={false}
      initialData="" getCurrentData={() => dnsInput}
      footerExtra={<Button type="button" size="sm" disabled={!ready || !parsed || !editing}
        onClick={() => { if (editing && parsed) void stage({ operation: 'listener_dns_set', name: editing.name, servers: parsed }) }}>
        {pending ? tr('groupSaving') : tr('draftStage')}
      </Button>}>
      <label className="block space-y-2 text-sm"><span>{tr('nativeDnsServers')}</span>
        <Textarea aria-label={tr('nativeDnsServers')} dir="ltr" value={dnsInput}
          rows={6} disabled={pending} placeholder={'1.1.1.1\n2606:4700:4700::1111'}
          onChange={event => setDnsInput(event.target.value)} />
      </label>
      <p className="mt-2 text-xs text-muted-foreground">{tr('nativeDnsFormatHint')}</p>
      {addresses.length > 16 && <p role="alert" className="text-xs text-destructive">{tr('nativeDnsTooMany')}</p>}
    </CoreEditorFormDialog>}
    <AlertDialog open={confirmRemove !== null} onOpenChange={open => { if (!open && !pending) setConfirmRemove(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('nativeDnsRemove')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('nativeDnsRemoveConfirm')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={!ready || !confirmRemove} onClick={event => {
          event.preventDefault()
          if (confirmRemove) void stage({ operation: 'listener_dns_remove', name: confirmRemove.name })
        }}>{tr('nativeDnsRemove')}</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </section>
}
