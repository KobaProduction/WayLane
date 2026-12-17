import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Badge } from '@/shared/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { $fetch } from '@/shared/api/http'
import { dnsAccountPayload, emptyDNSAccountDraft, type DNSAccount, type DNSAccountDraft, type DNSAccountVerification } from '@/entities/tls'

const api = '/api/acme/dns-accounts'
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Ошибка запроса'


type DNSAccountEditorState = { account?: DNSAccount } | null

type DNSAccountRowProps = {
  account: DNSAccount
  checked?: DNSAccountVerification
  busy: boolean
  openEditor: (account?: DNSAccount) => void
  verifyAccount: (account: DNSAccount) => Promise<void>
  setDeleteTarget: (account: DNSAccount) => void
}

function DNSAccountRow({ account, checked, busy, openEditor, verifyAccount, setDeleteTarget }: DNSAccountRowProps) {
  return <div className="space-y-3 rounded-md border p-3 text-sm">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="break-words font-medium">{account.name}</h3>
        <p className="text-xs text-muted-foreground">{account.provider === 'cloudflare' ? 'Cloudflare' : account.provider} · ACME-заявок: {account.order_count}</p>
      </div>
      <Badge variant="outline">{account.dns_token_configured ? 'Токен сохранён' : 'Токен отсутствует'}</Badge>
    </div>
    <p className="text-xs text-muted-foreground">Zone Read: {account.zone_token_configured ? 'отдельный токен сохранён' : 'используется DNS API Token'}</p>
    {checked && <div role="status" className="space-y-1 rounded-md border p-2 text-xs">
      <p className="font-medium">{checked.status === 'verified' ? 'Токен и чтение зон подтверждены' : 'Проверка не пройдена'}</p>
      <p>{checked.message}</p>
      {checked.status === 'verified' && <p className="text-muted-foreground">Право DNS Edit проверяется при выпуске тестового сертификата.</p>}
    </div>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => openEditor(account)}>Редактировать</Button>
      <Button size="sm" variant="outline" disabled={busy || !account.dns_token_configured} onClick={() => void verifyAccount(account)}>Проверить доступ</Button>
      <Button size="sm" variant="destructive" disabled={busy || account.order_count > 0} onClick={() => setDeleteTarget(account)}>Удалить</Button>
    </div>
    {account.order_count > 0 && <p className="text-xs text-muted-foreground">Аккаунт используется: удаление недоступно, токены можно заменить без изменения привязок.</p>}
  </div>
}

type DNSAccountEditorProps = {
  editor: DNSAccountEditorState
  draft: DNSAccountDraft
  busy: boolean
  editError: string
  canSave: boolean
  setDraft: (update: (draft: DNSAccountDraft) => DNSAccountDraft) => void
  closeEditor: () => void
  saveAccount: () => void
}

function DNSAccountEditorDialog({ editor, draft, busy, editError, canSave, setDraft, closeEditor, saveAccount }: DNSAccountEditorProps) {
  return (
    <Dialog open={editor !== null} onOpenChange={open => { if (!open && !busy) closeEditor() }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{editor?.account ? 'Редактировать DNS-аккаунт' : 'Добавить DNS-аккаунт'}</DialogTitle>
          <DialogDescription>Cloudflare DNS-01. {editor?.account ? 'Пустые поля токенов сохраняют текущие значения. Новые токены используются при следующем выпуске.' : 'Токены будут зашифрованы при сохранении.'}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); saveAccount() }}>
          {editError && <p role="alert" className="text-sm text-destructive">{editError}</p>}
          <label className="block space-y-1 text-sm"><span>Название аккаунта</span>
            <Input required maxLength={120} value={draft.name} disabled={busy} onChange={e => setDraft(old => ({ ...old, name: e.target.value }))} />
          </label>
          <label className="block space-y-1 text-sm"><span>{editor?.account ? 'Новый DNS API Token' : 'DNS API Token'}</span>
            <Input required={!editor?.account} type="password" autoComplete="new-password" minLength={10} maxLength={2048}
              value={draft.dnsToken} disabled={busy} onChange={e => setDraft(old => ({ ...old, dnsToken: e.target.value }))} />
          </label>
          <label className="block space-y-1 text-sm"><span>Zone Read Token (необязательно)</span>
            <Input type="password" autoComplete="new-password" minLength={10} maxLength={2048}
              value={draft.zoneToken} disabled={busy || draft.clearZoneToken} onChange={e => setDraft(old => ({ ...old, zoneToken: e.target.value }))} />
          </label>
          {editor?.account?.zone_token_configured && <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.clearZoneToken} disabled={busy} onChange={e => setDraft(old => ({ ...old, clearZoneToken: e.target.checked, zoneToken: '' }))} />
            Удалить отдельный Zone Read Token и использовать DNS API Token
          </label>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={closeEditor}>Отмена</Button>
            <Button type="submit" disabled={busy || !canSave}>Сохранить</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

type DNSAccountDeleteProps = {
  deleteTarget: DNSAccount | null
  setDeleteTarget: (account: DNSAccount | null) => void
  busy: boolean
  deleteAccount: () => void
}

function DNSAccountDeleteDialog({ deleteTarget, setDeleteTarget, busy, deleteAccount }: DNSAccountDeleteProps) {
  return (
    <AlertDialog open={deleteTarget !== null} onOpenChange={open => { if (!open && !busy) setDeleteTarget(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Удалить DNS-аккаунт?</AlertDialogTitle>
          <AlertDialogDescription>Аккаунт {deleteTarget?.name} и его сохранённые токены будут удалены. Связанные заявки удалять нельзя.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Отмена</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={e => { e.preventDefault(); deleteAccount() }}>Удалить аккаунт</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function withoutVerification(previous: Record<string, DNSAccountVerification>, id: string) {
  const next = { ...previous }
  delete next[id]
  return next
}

async function refreshSavedAccounts(refresh: () => Promise<void>, setError: (message: string) => void) {
  try {
    await refresh()
  } catch (error) {
    setError('Изменения сохранены, но список не обновился: ' + errorMessage(error))
  }
}

export function DNSAccountsPanel({ onOrders }: { onOrders: () => void }) {
  const [accounts, setAccounts] = useState<DNSAccount[]>([])
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editor, setEditor] = useState<DNSAccountEditorState>(null)
  const [draft, setDraft] = useState<DNSAccountDraft>(emptyDNSAccountDraft)
  const [editError, setEditError] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<DNSAccount | null>(null)
  const [verification, setVerification] = useState<Record<string, DNSAccountVerification>>({})

  const refresh = useCallback(async () => {
    const rows = await $fetch<DNSAccount[]>(api)
    setAccounts(rows)
    setVerification({})
    setLoaded(true)
  }, [])

  useEffect(() => {
    setBusy(true)
    void refresh().catch(e => setError(errorMessage(e))).finally(() => setBusy(false))
  }, [refresh])

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('')
    try { await action() } catch (e) { setError(errorMessage(e)) }
    finally { setBusy(false) }
  }

  function openEditor(account?: DNSAccount) {
    setEditor({ account })
    setDraft({ ...emptyDNSAccountDraft(), name: account?.name ?? '' })
    setEditError('')
  }

  function closeEditor() {
    setEditor(null); setDraft(emptyDNSAccountDraft()); setEditError('')
  }

  async function saveAccount() {
    const body = dnsAccountPayload(draft, editor?.account)
    if (!editor || !body || busy) return
    const account = editor.account
    setBusy(true); setEditError(''); setNotice('')
    try {
      await $fetch<DNSAccount>(account ? api + '/' + encodeURIComponent(account.id) : api, {
        method: account ? 'PATCH' : 'POST', body,
      })
      if (account) setVerification(previous => withoutVerification(previous, account.id))
      closeEditor()
      setNotice(account ? 'DNS-аккаунт обновлён. Привязки ACME сохранены.' : 'DNS-аккаунт создан. Токены сохранены в зашифрованном виде.')
      await refreshSavedAccounts(refresh, setError)
    } catch (e) { setEditError(errorMessage(e)) }
    finally { setBusy(false) }
  }

  async function verifyAccount(account: DNSAccount) {
    await run(async () => {
      const result = await $fetch<DNSAccountVerification>(api + '/' + encodeURIComponent(account.id) + '/verify', { method: 'POST' })
      setVerification(previous => ({ ...previous, [account.id]: result }))
    })
  }

  async function deleteAccount() {
    const account = deleteTarget
    if (!account || account.order_count || busy) return
    await run(async () => {
      await $fetch(api + '/' + encodeURIComponent(account.id), { method: 'DELETE' })
      setDeleteTarget(null)
      setNotice('Неиспользуемый DNS-аккаунт удалён.')
      await refresh()
    })
  }

  const payload = editor ? dnsAccountPayload(draft, editor.account) : null

  return <section className="bg-card space-y-4 rounded-xl border p-4 sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="font-semibold">DNS-аккаунты</h2>
        <p className="text-sm text-muted-foreground">Учётные данные DNS-01 для выпуска и продления сертификатов.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(refresh)}>Обновить</Button>
        <Button size="sm" disabled={busy} onClick={() => openEditor()}>Добавить аккаунт</Button>
      </div>
    </div>
    {error && <p role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive">{error}</p>}
    {notice && <p role="status" className="rounded-md border p-3 text-sm">{notice}</p>}
    {!loaded && busy && <p role="status" className="text-sm text-muted-foreground">Загрузка DNS-аккаунтов…</p>}
    {loaded && !accounts.length && <p className="text-sm text-muted-foreground">Нет DNS-аккаунтов. Добавьте Cloudflare API Token.</p>}
    {accounts.map(account => (
      <DNSAccountRow key={account.id} account={account} checked={verification[account.id]} {...{ busy, openEditor, verifyAccount, setDeleteTarget }} />
    ))}
    <p className="text-xs text-muted-foreground">Права Cloudflare: Zone:DNS:Edit и Zone:Zone:Read только для нужной зоны. Сохранённые токены не отображаются и не возвращаются через API.</p>
    <Button size="sm" variant="outline" onClick={onOrders}>Перейти к выпуску сертификатов</Button>
    <DNSAccountEditorDialog {...{ editor, draft, busy, editError, setDraft, closeEditor }} canSave={Boolean(payload)} saveAccount={() => void saveAccount()} />
    <DNSAccountDeleteDialog {...{ deleteTarget, setDeleteTarget, busy }} deleteAccount={() => void deleteAccount()} />
  </section>
}
