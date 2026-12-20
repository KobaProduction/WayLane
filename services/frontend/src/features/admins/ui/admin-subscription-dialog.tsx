import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Webhook } from 'lucide-react'
import { fetcher } from '@/shared/api/http'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Switch } from '@/shared/ui/switch'
import { DropdownMenuItem } from '@/shared/ui/dropdown-menu'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { SUBSCRIPTION_QUERY_KEY } from '@/entities/subscription'
import { isOwner, useAdmin } from '@/entities/administrator'
import { type SubscriptionIntegrations, validateCommercialAccessWebhookFields, validateWebhookFields } from '../model/subscription-integrations'

type Props = { adminId: number; username: string; compact?: boolean }
type FormProps = { initial: SubscriptionIntegrations; path: string; close: () => void }

function IntegrationForm({ initial, path, close }: FormProps) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const cache = useQueryClient()
  const [snapshot] = useState(initial)
  const [payment, setPayment] = useState(snapshot.commercial_access_webhook)
  const [events, setEvents] = useState(snapshot.device_events)
  const [secret, setSecret] = useState('')
  const [problem, setProblem] = useState('')
  const enabled = payment.enabled || events.webhook_enabled
  const save = useMutation({
    mutationFn: () => fetcher(path, { method: 'PUT', retry: 0, body: {
      edit_version: snapshot.edit_version, commercial_access_webhook: payment, device_events: events, signing_secret: secret || null,
    } }),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: SUBSCRIPTION_QUERY_KEY }); close() },
    retry: false, gcTime: 0,
  })
  const conflict = (save.error as { status?: number } | null)?.status === 409
  const submit = (event: FormEvent) => {
    event.preventDefault()
    event.stopPropagation()
    const translate = (key: string, fallback: string) => t(key, { defaultValue: fallback })
    const errors = [...validateCommercialAccessWebhookFields(payment, translate), ...validateWebhookFields(events, translate)]
    setProblem(errors[0] ?? '')
    if (!errors.length && !save.isPending && !conflict) save.mutate()
  }
  return <form onSubmit={submit} className="space-y-4">
    <fieldset className="space-y-3 text-sm" disabled={save.isPending}>
      <section className="space-y-3 rounded-lg border p-3">
        <label className="flex items-center justify-between gap-3 font-medium">{t('adminIntegrations.payment')}
          <Switch checked={payment.enabled} onCheckedChange={enabled => setPayment({ ...payment, enabled })} />
        </label>
        {payment.enabled && <>
          <Input type="url" required placeholder="https://" aria-label={t('adminIntegrations.payment')} dir="ltr"
            value={payment.webhook_url ?? ''} onChange={e => setPayment({ ...payment, webhook_url: e.target.value.trim() || null })} />
          <label className="flex items-center justify-between">{t('adminIntegrations.timeout')}
            <Input className="w-20" type="number" min={1} max={10} required value={payment.timeout_seconds || ''}
              onChange={e => setPayment({ ...payment, timeout_seconds: Number(e.target.value) })} />
          </label>
          {isOwner(admin) && <label className="flex justify-between">{t('adminIntegrations.private')}
            <Switch checked={payment.allow_private_network} onCheckedChange={value => setPayment({ ...payment, allow_private_network: value })} />
          </label>}
        </>}
      </section>
      <section className="space-y-3 rounded-lg border p-3">
        <label className="flex items-center justify-between gap-3 font-medium">{t('adminIntegrations.events')}
          <Switch checked={events.webhook_enabled} onCheckedChange={value => setEvents({ ...events, webhook_enabled: value })} />
        </label>
        {events.webhook_enabled && <>
          <Input type="url" required placeholder="https://" aria-label={t('adminIntegrations.events')} dir="ltr"
            value={events.webhook_url ?? ''} onChange={e => setEvents({ ...events, webhook_url: e.target.value.trim() || null })} />
          {isOwner(admin) && <label className="flex justify-between">{t('adminIntegrations.private')}
            <Switch checked={events.allow_private_network} onCheckedChange={value => setEvents({ ...events, allow_private_network: value })} />
          </label>}
        </>}
      </section>
      {enabled && <label className="block space-y-1">{t('adminIntegrations.secret')}
        <Input type="password" autoComplete="new-password" value={secret} onChange={e => setSecret(e.target.value)}
          required={!snapshot.signing_configured} minLength={32} maxLength={512}
          placeholder={t(snapshot.signing_configured ? 'adminIntegrations.keep' : 'adminIntegrations.length')} />
      </label>}
    </fieldset>
    {(problem || save.isError) && <p role="alert" className="text-sm text-destructive">{problem || t(conflict ? 'adminIntegrations.conflict' : 'adminIntegrations.failed')}</p>}
    <DialogFooter>
      <Button type="button" variant="outline" disabled={save.isPending} onClick={close}>{t('cancel')}</Button>
      <Button disabled={save.isPending || conflict} type="submit">{t('save')}</Button>
    </DialogFooter>
  </form>
}

export function AdminSubscriptionDialog({ adminId, username, compact = false }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const path = '/api/admins/' + adminId + '/subscription-settings'
  const query = useQuery({
    queryKey: ['admin-subscription-settings', adminId], enabled: open, gcTime: 0, retry: false,
    queryFn: ({ signal }) => fetcher<SubscriptionIntegrations>(path, { signal }), refetchOnWindowFocus: false,
  })
  const label = <><Webhook className="size-4" />{t('adminIntegrations.title')}</>
  return <>
    {compact
      ? <Button type="button" className="w-full justify-start" variant="outline" onClick={() => setOpen(true)}>{label}</Button>
      : <DropdownMenuItem onSelect={event => { event.preventDefault(); setOpen(true) }}>{label}</DropdownMenuItem>}
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('adminIntegrations.title')}</DialogTitle>
          <DialogDescription>{username}</DialogDescription>
        </DialogHeader>
        {query.isLoading && <p role="status">{t('loading')}</p>}
        {query.isError && <p role="alert">{t('adminIntegrations.failed')}</p>}
        {query.data && !query.isFetching && <IntegrationForm initial={query.data} path={path} close={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  </>
}
