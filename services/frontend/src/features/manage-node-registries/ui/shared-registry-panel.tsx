import { releaseKeys } from '@/entities/core-release'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { $fetch } from '@/shared/api/http'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { cn } from '@/shared/lib/utils'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'

type SharedGHCR = { repository: string; configured: boolean; username: string; updated_at: string | null }
const path = '/api/node-registry/tokens/ghcr'

type PackageAccess = Record<'node' | 'blazecore', 'allowed' | 'denied' | 'missing' | 'unavailable' | 'unconfigured'>

const newTokenUrl = 'https://github.com/settings/tokens/new?scopes=read:packages&description=WayLane%20GHCR'

function CreateTokenLink() {
  const { t } = useTranslation()
  return <Button asChild size="sm" variant="outline" className="flex-1 gap-2 sm:flex-none [&>svg]:size-4">
    <a href={newTokenUrl} target="_blank" rel="noopener noreferrer">
      {t('nodes.tokens.createGHCR')} <ExternalLink aria-hidden="true" />
    </a>
  </Button>
}

type ToolbarProps = { canUpdate: boolean; editing: boolean; busy: boolean; loading: boolean; refresh: () => void }

function RegistryToolbar({ canUpdate, editing, busy, loading, refresh }: ToolbarProps) {
  const { t } = useTranslation()
  return <div className={cn('flex flex-wrap items-center justify-between gap-3', editing && 'max-w-2xl')}>
    <h2 className="text-sm font-semibold">{t('nodes.tokens.ghcrTitle')}</h2>
    <div className="flex w-full items-center gap-2 sm:w-auto">
      {canUpdate && <CreateTokenLink />}
      <Button size="sm" variant="outline" className="size-9 shrink-0 p-0 [&>svg]:size-4"
        aria-label={t('nodes.infrastructure.refresh')} title={t('nodes.infrastructure.refresh')} disabled={busy || loading} onClick={refresh}>
        <RefreshCw aria-hidden="true" className={cn(loading && 'animate-spin')} />
      </Button>
    </div>
  </div>
}

function RegistryCheck() {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<PackageAccess>()
  const check = async () => {
    setPending(true)
    try {
      setResult(await $fetch<PackageAccess>(path + '/check', { method: 'POST', retry: 0, timeout: 15000 }))
    } catch { setResult({ node: 'unavailable', blazecore: 'unavailable' }) }
    finally { setPending(false) }
  }
  return <div className="flex flex-wrap items-center gap-3">
    <Button size="sm" variant="outline" disabled={pending} onClick={() => void check()}>
      {t(pending ? 'nodes.workspace.loading' : 'serverInfo.checkGhcr')}
    </Button>
    {result && !pending && <div role="status" className="flex flex-wrap gap-3 text-sm">
      <span>WayLane Node · {t('serverInfo.ghcr_' + result.node)}</span>
      <span>BlazeCore · {t('serverInfo.ghcr_' + result.blazecore)}</span>
    </div>}
  </div>
}

function SharedRegistryMetadata({ metadata, canUpdate, disabled, edit, remove }: {
  metadata: SharedGHCR; canUpdate: boolean; disabled: boolean; edit: () => void; remove: () => void;
}) {
  const { t } = useTranslation()
  return <div className="min-w-0 rounded-md border">
      <Table className="min-w-[560px]"><TableHeader><TableRow>
        <TableHead>{t('nodes.workspace.imageRegistry')}</TableHead><TableHead>{t('nodes.workspace.state')}</TableHead>
        <TableHead>{t('nodes.tokens.ghcrUsername')}</TableHead><TableHead>{t('nodes.tokens.lastChanged')}</TableHead>
        {canUpdate && <TableHead className="text-end">{t('nodes.workspace.action')}</TableHead>}
      </TableRow></TableHeader><TableBody><TableRow>
        <TableCell className="break-all font-medium">ghcr.io</TableCell>
        <TableCell><Badge variant={metadata.configured ? 'green' : 'outline'}>{t(metadata.configured ? 'nodes.tokens.ghcrConfigured' : 'nodes.tokens.ghcrMissing')}</Badge></TableCell>
        <TableCell className="break-all">{metadata.username || '—'}</TableCell>
        <TableCell className="whitespace-nowrap text-xs">{metadata.updated_at ? new Date(metadata.updated_at).toLocaleString() : '—'}</TableCell>
        {canUpdate && <TableCell><div className="flex justify-end gap-1">
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => { edit() }}>
            {t(metadata.configured ? 'nodes.tokens.replaceGHCR' : 'nodes.tokens.saveGHCR')}</Button>
          {metadata.configured && <Button size="sm" variant="ghost" disabled={disabled} onClick={() => { remove() }}>{t('nodes.tokens.removeGHCR')}</Button>}
        </div></TableCell>}
      </TableRow></TableBody></Table>
    </div>
}

function useRegistrySetup() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const query = useQueryClient()
  const setup = params.get('setup') === 'ghcr'
  const returnNode = setup ? params.get('node') : null
  const autoOpen = useRef(setup)
  const changed = (saved: boolean) => {
    query.removeQueries({ queryKey: releaseKeys.all })
    if (saved && returnNode && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(returnNode)) {
      navigate('/nodes/registry/' + returnNode + '?install=blazecore', { replace: true })
    }
  }
  return { autoOpen, changed }
}

/** Shared image credentials are independent of enrollment invitations.
 * Only metadata is read. Password drafts are local and write-only.
 */
export function SharedRegistryPanel() {
  const { t } = useTranslation()
  const tr = (key: string) => t('nodes.infrastructure.' + key)
  const { admin } = useAdmin()
  const { autoOpen, changed } = useRegistrySetup()
  const canRead = hasPermission(admin, 'nodes', 'read')
  const canUpdate = hasPermission(admin, 'nodes', 'update')
  const [metadata, setMetadata] = useState<SharedGHCR | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [writeError, setWriteError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [confirm, setConfirm] = useState<'save' | 'remove' | null>(null)
  const [login, setLogin] = useState('')
  const [pat, setPat] = useState('')
  const revision = useRef(0)
  const inFlight = useRef(false)

  const load = useCallback(async () => {
    if (!canRead) return
    const id = ++revision.current
    setLoading(true); setError(false)
    try {
      const value = await $fetch<SharedGHCR>(path)
      if (id !== revision.current) return
      setMetadata(value)
      if (autoOpen.current && canUpdate) {
        autoOpen.current = false
        setLogin(value.username)
        setEditing(true)
      }
    } catch { if (id === revision.current) setError(true) }
    finally { if (id === revision.current) setLoading(false) }
  }, [canRead, canUpdate, autoOpen])
  useEffect(() => { void load(); return () => { revision.current++ } }, [load])

  const closeEditor = () => { setEditing(false); setLogin(''); setPat(''); setWriteError(false) }
  const submit = async () => {
    if (!confirm || !canUpdate || inFlight.current || error || loading || !metadata) return
    if (confirm === 'save' && (!login.trim() || !pat)) return
    inFlight.current = true
    setBusy(true); setWriteError(false)
    try {
      const value = confirm === 'save'
        ? await $fetch<SharedGHCR>(path, { method: 'PUT', body: { username: login.trim(), token: pat } })
        : await $fetch<SharedGHCR>(path, { method: 'DELETE' })
      setMetadata(value)
      toast.success(t(confirm === 'save' ? 'nodes.tokens.ghcrSaved' : 'nodes.tokens.ghcrRemoved'))
      setConfirm(null); closeEditor()
      changed(confirm === 'save')
    } catch { setWriteError(true); toast.error(t('nodes.tokens.actionError')) }
    finally { inFlight.current = false; setBusy(false) }
  }

  if (!canRead) return <p className="p-4 text-sm text-muted-foreground">{t('nodes.logs.noAccess')}</p>
  return <section className="min-w-0 space-y-3 px-4 py-3">
    <RegistryToolbar canUpdate={canUpdate} editing={editing} busy={busy} loading={loading} refresh={() => void load()} />
    {loading && !metadata && <p role="status" className="text-sm text-muted-foreground">{t('nodes.workspace.loading')}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{t('nodes.tokens.loadError')}</p>}
    {metadata && !editing && <SharedRegistryMetadata metadata={metadata} canUpdate={canUpdate} disabled={busy || loading || error}
      edit={() => { setLogin(metadata.username); setPat(''); setEditing(true) }}
      remove={() => { setWriteError(false); setConfirm('remove') }} />}
    {canUpdate && !editing && metadata?.configured && <RegistryCheck key={metadata.updated_at} />}
    {canUpdate && editing && <form className="max-w-2xl space-y-4 rounded-lg border bg-card p-4" onSubmit={event => {
      event.preventDefault()
      if (login.trim() && pat && !busy && !error) { setWriteError(false); setConfirm('save') }
    }}>
      <div className="space-y-1"><Label htmlFor="ghcr-username">{t('nodes.tokens.ghcrUsername')}</Label>
        <Input id="ghcr-username" autoComplete="username" maxLength={128} value={login} onChange={event => setLogin(event.target.value)} /></div>
      <div className="space-y-1">
        <Label htmlFor="ghcr-pat">{t('nodes.tokens.ghcrToken')}</Label>
        <Input id="ghcr-pat" type="password" autoComplete="new-password" maxLength={1024} value={pat} onChange={event => setPat(event.target.value)} />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={closeEditor}>{t('cancel')}</Button>
        <Button type="submit" size="sm" disabled={busy || loading || error || !login.trim() || !pat}>{t('nodes.tokens.saveGHCR')}</Button>
      </div>
    </form>}
    <AlertDialog open={confirm !== null} onOpenChange={open => { if (!open && !busy) setConfirm(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{t(confirm === 'remove' ? 'nodes.tokens.removeGHCR' : 'nodes.tokens.saveGHCR')}</AlertDialogTitle>
        <AlertDialogDescription>{confirm === 'remove' ? t('nodes.tokens.removeGHCRConfirm') : tr('registryChangeWarning')}</AlertDialogDescription>
      </AlertDialogHeader>
      {writeError && <p role="alert" className="text-sm text-destructive">{t('nodes.tokens.actionError')}</p>}
      <AlertDialogFooter><AlertDialogCancel disabled={busy}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={busy || loading || error} onClick={event => { event.preventDefault(); void submit() }}>{t('nodes.blazecore.confirm')}</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </section>
}
