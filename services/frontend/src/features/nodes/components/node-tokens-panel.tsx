import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ClipboardCopy, MoreHorizontal, Plus } from 'lucide-react'
import { $fetch } from '@/service/http'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

export type DiscoveryInvitation = {
  id: number
  label: string
  created_at: string
  expires_at: string | null
  revoked: '0' | '1'
  auto_approve: '0' | '1'
}

const invitationPath = '/api/node-registry/discovery-tokens'
const lifetimes = ['24', '168', '720', '0'] as const
type Lifetime = typeof lifetimes[number]
const lifetimeKeys = { '24': 'oneDay', '168': 'sevenDays', '720': 'thirtyDays', '0': 'noExpiry' } as const
type InvitationAction = 'rename' | 'extend' | 'rotate' | 'enable' | 'disable' | 'autoOn' | 'autoOff'
type Intent = { item: DiscoveryInvitation; action: InvitationAction }
const actionKeys: Record<InvitationAction, string> = {
  rename: 'rename', extend: 'extendExpiry', rotate: 'rotate',
  enable: 'enable', disable: 'disable', autoOn: 'enableAuto', autoOff: 'disableAuto',
}

export function invitationLifetime(value: Lifetime, create = false) {
  return value === '0' && create ? null : Number(value)
}

function LifetimeSelect({ id, value, onChange, disabled }: { id: string; value: Lifetime; onChange: (value: Lifetime) => void; disabled?: boolean }) {
  const { t } = useTranslation()
  return <div className="space-y-1">
    <Label htmlFor={id}>{t('nodes.tokens.lifetime')}</Label>
    <select id={id} className="border-input bg-background h-9 w-full rounded-md border px-2 text-sm" disabled={disabled}
      value={value} onChange={event => {
        const next = lifetimes.find(item => item === event.target.value)
        if (next !== undefined) onChange(next)
      }}>
      {lifetimes.map(value => <option key={value} value={value}>{t('nodes.tokens.' + lifetimeKeys[value])}</option>)}
    </select>
  </div>
}

export default function NodeTokensPanel() {
  const { t, i18n } = useTranslation()
  const tr = (key: string) => t('nodes.infrastructure.' + key)
  const { admin } = useAdmin()
  const canRead = hasPermission(admin, 'nodes', 'read')
  const canCreate = hasPermission(admin, 'nodes', 'create')
  const canUpdate = hasPermission(admin, 'nodes', 'update')
  const [invitations, setInvitations] = useState<DiscoveryInvitation[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [actionError, setActionError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [autoApprove, setAutoApprove] = useState(false)
  const [lifetime, setLifetime] = useState<Lifetime>('168')
  const [oneTime, setOneTime] = useState('')
  const [intent, setIntent] = useState<Intent | null>(null)
  const [editLabel, setEditLabel] = useState('')
  const [actionLifetime, setActionLifetime] = useState<Lifetime>('168')
  const revision = useRef(0)
  const inFlight = useRef(false)

  const load = useCallback(async () => {
    if (!canRead) return
    const id = ++revision.current
    setLoading(true); setLoadError(false)
    try {
      const result = await $fetch<{ invitations: DiscoveryInvitation[] }>(invitationPath)
      if (id === revision.current) setInvitations(result.invitations)
    } catch { if (id === revision.current) setLoadError(true) }
    finally { if (id === revision.current) setLoading(false) }
  }, [canRead])

  useEffect(() => {
    void load()
    return () => { revision.current++ }
  }, [load])

  const call = async (task: () => Promise<void>, message: string) => {
    if (inFlight.current || loadError || loading || invitations === null) return
    inFlight.current = true
    setBusy(true); setActionError(false)
    try { await task(); toast.success(message); await load() }
    catch { setActionError(true); toast.error(t('nodes.tokens.actionError')) }
    finally { inFlight.current = false; setBusy(false) }
  }
  const createInvitation = async () => {
    if (!canCreate || !label.trim() || oneTime) return
    await call(async () => {
      const data = await $fetch<{ discovery_token: string }>(invitationPath, {
        method: 'POST', body: { label: label.trim(), auto_approve: autoApprove, lifetime_hours: invitationLifetime(lifetime, true) },
      })
      setOneTime(data.discovery_token)
      setLabel(''); setAutoApprove(false); setCreateOpen(false)
    }, t('nodes.invitationCreated'))
  }

  const ask = (item: DiscoveryInvitation, action: InvitationAction) => {
    if (!canUpdate || busy || loading || loadError || (action === 'rotate' && oneTime)) return
    setActionError(false)
    setEditLabel(item.label)
    setActionLifetime('168')
    setIntent({ item, action })
  }

  const applyIntent = async () => {
    if (!intent || !canUpdate || busy || loading || loadError) return
    const { item, action } = intent
    const path = invitationPath + '/' + item.id
    if (action === 'rename' && !editLabel.trim()) return
    if (action === 'rotate' && oneTime) return
    await call(async () => {
      if (action === 'rotate') {
        const data = await $fetch<{ discovery_token: string }>(path + '/rotate', {
          method: 'POST', body: { lifetime_hours: invitationLifetime(actionLifetime) },
        })
        setOneTime(data.discovery_token)
      } else {
        const patch = action === 'rename' ? { label: editLabel.trim() } :
          action === 'extend' ? { lifetime_hours: invitationLifetime(actionLifetime) } :
          action === 'enable' || action === 'disable' ? { enabled: action === 'enable' } :
          { auto_approve: action === 'autoOn' }
        await $fetch(path, { method: 'PATCH', body: patch })
      }
      setIntent(null)
    }, t(action === 'rotate' ? 'nodes.tokens.rotated' : 'nodes.tokens.settingsSaved'))
  }

  const copyOneTime = async () => {
    try { await navigator.clipboard.writeText(oneTime); toast.success(t('nodes.tokenCopied')) }
    catch { toast.error(t('nodes.copyUnavailable')) }
  }

  if (!canRead) return <p className="p-4 text-sm text-muted-foreground">{t('nodes.logs.noAccess')}</p>
  const disabled = busy || loading || loadError
  return <section className="min-w-0 space-y-3 px-4 py-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-sm text-muted-foreground">{t('nodes.invitationList')} {invitations && '(' + invitations.length + ')'}</span>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={busy || loading} onClick={() => void load()}>{tr('refresh')}</Button>
        {canCreate && <Button size="sm" disabled={disabled || !!oneTime} aria-expanded={createOpen}
          onClick={() => setCreateOpen(value => !value)}><Plus className="size-4" />{t('nodes.createInvitation')}</Button>}
      </div>
    </div>
    {loadError && <p role="alert" className="text-sm text-destructive">{t('nodes.tokens.loadError')}</p>}
    {actionError && <p role="alert" className="text-sm text-destructive">{t('nodes.tokens.actionError')}</p>}
    {canCreate && createOpen && <form className="max-w-3xl space-y-3 rounded-md border p-3" onSubmit={event => { event.preventDefault(); void createInvitation() }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1"><Label htmlFor="discovery-label">{t('nodes.invitationLabel')}</Label>
          <Input id="discovery-label" value={label} maxLength={120} required onChange={event => setLabel(event.target.value)} />
        </div>
        <LifetimeSelect id="discovery-lifetime" value={lifetime} onChange={setLifetime} disabled={disabled} />
      </div>
      <label className="flex items-start gap-2 text-sm"><Checkbox checked={autoApprove} onCheckedChange={value => setAutoApprove(value === true)} />
        <span>{t('nodes.autoApproveNote')}</span></label>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setCreateOpen(false)}>{t('cancel')}</Button>
        <Button type="submit" size="sm" disabled={disabled || !label.trim() || !!oneTime}>{t('nodes.createInvitation')}</Button>
      </div>
    </form>}
    {oneTime && <div className="max-w-3xl space-y-2 rounded-md border p-3" role="status">
      <p className="text-sm font-medium">{t('nodes.tokenReady')}</p>
      <div className="flex flex-wrap gap-2">
        <Input aria-label="DISCOVERY_TOKEN" readOnly value={oneTime} autoComplete="off" onFocus={event => event.target.select()} className="min-w-0 flex-1 font-mono text-xs" />
        <Button size="sm" variant="outline" onClick={() => void copyOneTime()}><ClipboardCopy className="size-4" />{t('nodes.copyToken')}</Button>
        <Button size="sm" variant="ghost" onClick={() => setOneTime('')}>{t('nodes.tokens.hideToken')}</Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('nodes.tokenOnceWarning')}</p>
    </div>}
    {loading && !invitations && <p role="status" className="text-sm text-muted-foreground">{t('nodes.workspace.loading')}</p>}
    {invitations && invitations.length === 0 && <p className="py-2 text-sm text-muted-foreground">{t('nodes.tokens.emptyDiscovery')}</p>}
    {!!invitations?.length && <div className="min-w-0 rounded-md border">
      <Table className="min-w-[590px]"><TableHeader><TableRow>
        <TableHead>{t('nodes.invitationLabel')}</TableHead><TableHead>{t('nodes.workspace.state')}</TableHead>
        <TableHead>{t('nodes.tokens.expiry')}</TableHead><TableHead>{tr('approval')}</TableHead>
        {canUpdate && <TableHead className="text-end">{t('nodes.workspace.action')}</TableHead>}
      </TableRow></TableHeader><TableBody>{invitations.map(item => {
        const expired = !!item.expires_at && new Date(item.expires_at).getTime() <= Date.now()
        const active = item.revoked !== '1' && !expired
        const actions: InvitationAction[] = [item.auto_approve === '1' ? 'autoOff' : 'autoOn', item.revoked === '1' ? 'enable' : 'disable', 'extend', 'rotate', 'rename']
        return <TableRow key={item.id}>
          <TableCell className="break-words font-medium">{item.label}</TableCell>
          <TableCell><Badge variant={active ? 'green' : 'outline'}>{item.revoked === '1' ? t('nodes.invitationRevokedStatus') : expired ? t('nodes.tokens.expired') : t('nodes.tokens.active')}</Badge></TableCell>
          <TableCell className="whitespace-nowrap text-xs tabular-nums">{item.expires_at ? new Date(item.expires_at).toLocaleString(i18n.language) : t('nodes.tokens.noExpiry')}</TableCell>
          <TableCell className="text-xs">{item.auto_approve === '1' ? t('nodes.invitationAutoStatus') : t('nodes.invitationManualStatus')}</TableCell>
          {canUpdate && <TableCell className="text-end">
            <DropdownMenu><DropdownMenuTrigger asChild><Button size="icon-md" variant="ghost" disabled={disabled} aria-label={t('nodes.workspace.action') + ': ' + item.label}><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">{actions.map(action => <DropdownMenuItem key={action} disabled={action === 'rotate' && !!oneTime}
                onSelect={() => ask(item, action)}>{t('nodes.tokens.' + actionKeys[action])}</DropdownMenuItem>)}</DropdownMenuContent>
            </DropdownMenu>
          </TableCell>}
        </TableRow>
      })}</TableBody></Table>
    </div>}
    <AlertDialog open={intent !== null} onOpenChange={open => { if (!open && !busy) setIntent(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{intent && t('nodes.tokens.' + actionKeys[intent.action])}</AlertDialogTitle>
        <AlertDialogDescription>{intent?.item.label}{intent?.action === 'rotate' && ' — ' + t('nodes.tokens.rotateConfirm', { name: intent.item.label })}
          {intent?.action === 'autoOn' && ' — ' + t('nodes.autoApproveNote')}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {intent?.action === 'rename' && <Input aria-label={t('nodes.tokens.rename')} value={editLabel} maxLength={120} onChange={event => setEditLabel(event.target.value)} />}
      {(intent?.action === 'extend' || intent?.action === 'rotate') && <LifetimeSelect id="invitation-action-lifetime" value={actionLifetime} onChange={setActionLifetime} disabled={busy} />}
      {actionError && <p role="alert" className="text-sm text-destructive">{t('nodes.tokens.actionError')}</p>}
      <AlertDialogFooter><AlertDialogCancel disabled={busy}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={disabled || (intent?.action === 'rename' && !editLabel.trim())}
          onClick={event => { event.preventDefault(); void applyIntent() }}>{t('nodes.blazecore.confirm')}</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </section>
}
