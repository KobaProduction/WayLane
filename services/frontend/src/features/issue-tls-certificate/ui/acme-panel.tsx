import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/shared/ui/button'
import { CompactIdentifier } from '@/shared/ui/compact-identifier'
import { Input } from '@/shared/ui/input'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { $fetch } from '@/shared/api/http'

import type { DNSAccount } from '@/entities/tls'

type ACMEOrder = {
  id: string
  name: string
  preset_id: string | null
  dns_account_id: string
  domains: string[]
  environment: string
  status: string
  auto_renew: boolean
  last_error: string | null
  next_renewal_at: string | null
}

const api = '/api/acme'
const message = (error: unknown) => error instanceof Error ? error.message : 'Ошибка запроса'


type CertificateEnvironment = 'staging' | 'production'
type AcmeOrderDraft = {
  orderName: string
  domainList: string
  email: string
  accountId: string
  environment: CertificateEnvironment
  autoRenew: boolean
}

function acmeOrderBody({ orderName, domainList, email, accountId, environment, autoRenew }: AcmeOrderDraft) {
  const domains = domainList.split(/[\s,]+/).filter(Boolean)
  const name = orderName.trim()
  const contact = email.trim()
  if (!name || !contact || !accountId || !domains.length) {
    throw new Error('Укажите название, email, Cloudflare-аккаунт и домены.')
  }
  return { name, dns_account_id: accountId, domains, email: contact, environment, auto_renew: autoRenew }
}

type AcmeOrderFormProps = AcmeOrderDraft & {
  accounts: DNSAccount[]
  busy: boolean
  loaded: boolean
  createOrder: () => void
  setOrderName: (value: string) => void
  setDomainList: (value: string) => void
  setEmail: (value: string) => void
  setAccountId: (value: string) => void
  setEnvironment: (value: CertificateEnvironment) => void
  setAutoRenew: (value: boolean) => void
}

function AcmeOrderForm(props: AcmeOrderFormProps) {
  const { accounts, busy, loaded, createOrder, orderName, domainList, email, accountId, environment, autoRenew,
    setOrderName, setDomainList, setEmail, setAccountId, setEnvironment, setAutoRenew } = props
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <h3 className="font-semibold">Выпуск сертификата</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span>Название сертификата</span>
          <Input placeholder="example.com wildcard" value={orderName} onChange={e => setOrderName(e.target.value)} />
        </label>
        <label className="space-y-1 text-sm">
          <span>ACME email</span>
          <Input type="email" placeholder="certs@example.com" value={email} onChange={e => setEmail(e.target.value)} />
        </label>
        <label className="space-y-1 text-sm sm:col-span-2">
          <span>Домены (через запятую или пробел)</span>
          <Input placeholder="example.com, *.example.com" value={domainList} onChange={e => setDomainList(e.target.value)} />
        </label>
        <label className="space-y-1 text-sm">
          <span>DNS-аккаунт</span>
          <select className="bg-background w-full rounded-md border px-3 py-2" value={accountId} onChange={e => setAccountId(e.target.value)}>
            <option value="">Выбрать</option>
            {accounts.map(account => <option key={account.id} value={account.id}>{account.name} ({account.provider})</option>)}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span>Let's Encrypt</span>
          <select className="bg-background w-full rounded-md border px-3 py-2" value={environment}
            onChange={e => setEnvironment(e.target.value as CertificateEnvironment)}>
            <option value="staging">Staging — тестирование</option>
            <option value="production">Production — доверенный сертификат</option>
          </select>
        </label>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={autoRenew} onChange={e => setAutoRenew(e.target.checked)} />
        Продлевать при наступлении срока (за 7 дней, при запуске задания)
      </label>
      <Button disabled={busy || !loaded || !accountId || !orderName.trim() || !email.trim() || !domainList.trim()} onClick={createOrder}>Запросить сертификат</Button>
      <p className="text-muted-foreground text-xs">
        Выпуск выполняется на сервере в отдельной задаче. Для регулярного продления нужно
        запланировать одноразовую команду <code>waylane acme-renew-due</code> во внешнем оркестраторе.
      </p>
    </div>
  )
}

type AcmeOrderActions = {
  manage: boolean
  busy: boolean
  renew: (id: string) => void
  toggleRenew: (order: ACMEOrder) => void
  setDeleteTarget: (order: ACMEOrder) => void
}

function AcmeOrderCard({ order, accountName, manage, busy, renew, toggleRenew, setDeleteTarget }: AcmeOrderActions & { order: ACMEOrder; accountName: string }) {
  return (
    <div className="space-y-2 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{order.name}</strong>
        <span>{order.status} · {order.environment}</span>
      </div>
      <div className="break-words text-muted-foreground">{order.domains.join(', ')}</div>
      <div className="text-muted-foreground">DNS-аккаунт: {accountName}</div>
      {order.preset_id && <div className="text-muted-foreground">TLS-пресет: <CompactIdentifier value={order.preset_id} /></div>}
      {order.next_renewal_at && <div className="text-muted-foreground">
        Следующее продление: {new Date(order.next_renewal_at).toLocaleString()}
      </div>}
      {order.last_error && <p className="text-destructive">{order.last_error}</p>}
      {manage && <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy || order.status === 'running'} onClick={() => renew(order.id)}>
          {order.preset_id ? 'Запросить продление' : 'Повторить выпуск'}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => toggleRenew(order)}>
          {order.auto_renew ? 'Отключить автопродление' : 'Включить автопродление'}
        </Button>
        <Button size="sm" variant="destructive" disabled={busy || order.status === 'running'} onClick={() => setDeleteTarget(order)}>
          Удалить заявку
        </Button>
      </div>}
    </div>
  )
}

type AcmeOrderListProps = AcmeOrderActions & {
  loaded: boolean
  orders: ACMEOrder[]
  accounts: DNSAccount[]
  refreshOrders: () => void
  renewDue: () => void
}

function AcmeOrderList({ manage, loaded, busy, orders, accounts, refreshOrders, renewDue, renew, toggleRenew, setDeleteTarget }: AcmeOrderListProps) {
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{manage ? 'ACME-заявки и продление' : 'Заявки на выпуск'}</h3>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={refreshOrders}>Обновить статусы</Button>
          {manage && <Button variant="outline" size="sm" disabled={busy} onClick={renewDue}>Продлить истекающие</Button>}
        </div>
      </div>
      {!loaded && busy && <p role="status" className="text-sm text-muted-foreground">Загрузка ACME-заявок…</p>}
      {loaded && !orders.length && <p className="text-muted-foreground text-sm">Заявок пока нет.</p>}
      {orders.map(order => (
        <AcmeOrderCard key={order.id} order={order} {...{ manage, busy, renew, toggleRenew, setDeleteTarget }}
          accountName={accounts.find(account => account.id === order.dns_account_id)?.name ?? 'Недоступен'} />
      ))}
    </div>
  )
}

function AcmeOrderDeleteDialog({ deleteTarget, busy, setDeleteTarget, removeOrder }: {
  deleteTarget: ACMEOrder | null
  busy: boolean
  setDeleteTarget: (order: ACMEOrder | null) => void
  removeOrder: () => void
}) {
  return (
    <AlertDialog open={deleteTarget !== null} onOpenChange={open => { if (!open && !busy) setDeleteTarget(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Удалить ACME-заявку?</AlertDialogTitle>
          <AlertDialogDescription>Автоматизация выпуска для {deleteTarget?.name} будет удалена. Уже выпущенный сертификат и его привязки останутся.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Отмена</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={e => { e.preventDefault(); removeOrder() }}>Удалить заявку</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function AcmePanelHeading() {
  return (
    <div>
      <h2 className="text-lg font-semibold">ACME / Let's Encrypt</h2>
      <p className="text-muted-foreground mt-1 text-sm">
        Выпуск и продление через DNS-01 Cloudflare. Сертификаты сохраняются в общем каталоге TLS и могут назначаться VPN-ядрам.
      </p>
    </div>
  )
}

type AcmePanelProps = { active: boolean } & ({ mode: 'issue'; onAccounts: () => void } | { mode: 'renewals' })

export function ACMEPanel(props: AcmePanelProps) {
  const { active } = props
  const [accounts, setAccounts] = useState<DNSAccount[]>([])
  const [orders, setOrders] = useState<ACMEOrder[]>([])
  const [orderName, setOrderName] = useState('')
  const [domainList, setDomainList] = useState('')
  const [email, setEmail] = useState('')
  const [accountId, setAccountId] = useState('')
  const [environment, setEnvironment] = useState<CertificateEnvironment>('staging')
  const [autoRenew, setAutoRenew] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<ACMEOrder | null>(null)
  const [loaded, setLoaded] = useState(false)

  const refresh = useCallback(async () => {
    const [dns, jobs] = await Promise.all([
      $fetch<DNSAccount[]>(api + '/dns-accounts'),
      $fetch<ACMEOrder[]>(api + '/orders'),
    ])
    setAccounts(dns)
    setAccountId(current => dns.some(account => account.id === current) ? current : '')
    setOrders(jobs)
    setLoaded(true)
  }, [])

  useEffect(() => {
    if (!active) return
    setBusy(true); setError('')
    void refresh().catch(e => setError(message(e))).finally(() => setBusy(false))
  }, [refresh, active])

  async function execute(action?: () => Promise<void>) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action?.()
      await refresh()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  function createOrder() {
    void execute(async () => {
      const body = acmeOrderBody({ orderName, domainList, email, accountId, environment, autoRenew })
      await $fetch<{ id: string }>(api + '/orders', { method: 'POST', body })
      setOrderName('')
      setDomainList('')
      setNotice('Заявка создана. Нажмите «Обновить статусы» для проверки выдачи.')
    })
  }

  function renew(orderId: string) {
    void execute(async () => {
      await $fetch(api + '/orders/' + orderId + '/renew', { method: 'POST' })
      setNotice('Запрос на выпуск/обновление сертификата отправлен.')
    })
  }

  function toggleRenew(order: ACMEOrder) {
    void execute(async () => {
      await $fetch(api + '/orders/' + order.id, {
        method: 'PATCH', body: { auto_renew: !order.auto_renew },
      })
      setNotice('Настройка продления сохранена.')
    })
  }

  function renewDue() {
    void execute(async () => {
      const result = await $fetch<{ queued: number }>(api + '/renew-due', { method: 'POST' })
      setNotice('Запланировано заявок: ' + result.queued)
    })
  }

  function removeOrder() {
    if (!deleteTarget || busy || deleteTarget.status === 'running') return
    const order = deleteTarget
    void execute(async () => {
      await $fetch(api + '/orders/' + encodeURIComponent(order.id), { method: 'DELETE' })
      setDeleteTarget(null)
      setNotice('ACME-заявка удалена. Выпущенный сертификат и его привязки сохранены.')
    })
  }

  return (
    <section className="bg-card space-y-6 rounded-xl border p-5">
      {props.mode === 'issue' && <AcmePanelHeading />}
      {error && <div role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive">{error}</div>}
      {notice && <div role="status" className="rounded-md border p-3 text-sm">{notice}</div>}
      {props.mode === 'issue' && <>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground">{accounts.length ? 'Выберите сохранённый DNS-аккаунт для выпуска.' : 'Для выпуска добавьте DNS-аккаунт.'}</span>
          <Button size="sm" variant="outline" onClick={props.onAccounts}>DNS-аккаунты</Button>
        </div>
        <AcmeOrderForm {...{ accounts, busy, loaded, createOrder, orderName, domainList, email, accountId, environment,
          autoRenew, setOrderName, setDomainList, setEmail, setAccountId, setEnvironment, setAutoRenew }} />
      </>}
      <AcmeOrderList manage={props.mode === 'renewals'} {...{ loaded, busy, orders, accounts, renewDue, renew, toggleRenew, setDeleteTarget }}
        refreshOrders={() => void execute()} />
      {props.mode === 'renewals' && <AcmeOrderDeleteDialog {...{ deleteTarget, busy, setDeleteTarget, removeOrder }} />}
    </section>
  )
}
