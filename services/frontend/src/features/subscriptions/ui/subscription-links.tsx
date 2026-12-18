import { useState, type FormEvent } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Copy, RefreshCw, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { fetcher } from '@/shared/api/http'

type Links = {
  public_uuid: string
  url: string
  generation: number
  legacy_url: string | null
  legacy_expires_at: string | null
  legacy_last_used_at: string | null
}

type Props = { uuid: string; editable: boolean; close: () => void; restoreFocus?: () => void }

function localTime(value: string | null) {
  if (!value) return ''
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export function SubscriptionLinks({ uuid, editable, close, restoreFocus }: Props) {
  const { t } = useTranslation()
  const path = '/api/subscriptions/' + uuid + '/links'
  const query = useQuery({
    queryKey: ['subscription-links', uuid],
    queryFn: ({ signal }) => fetcher<Links>(path, { signal }),
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  })
  return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl"
        onCloseAutoFocus={event => { if (restoreFocus) { event.preventDefault(); restoreFocus() } }}>
        <DialogHeader>
          <DialogTitle>{t('subscriptionLinks.title')}</DialogTitle>
          <DialogDescription className="break-all font-mono">{uuid}</DialogDescription>
        </DialogHeader>
        {query.isSuccess ? <LinksForm initial={query.data} path={path} editable={editable} close={close} />
          : <p role="status">{t(query.isError ? (query.error as { status?: number }).status === 503 ? 'subscriptionLinks.unavailable' : 'subscriptionRequestFailed' : 'loading')}</p>}
      </DialogContent>
    </Dialog>
  )
}

function legacyExpiry(alias: string, expiry: string, previous: string | null) {
  if (!alias.trim() || !expiry) return null
  return expiry === localTime(previous) ? previous : new Date(expiry).toISOString()
}

type Text = ReturnType<typeof useTranslation>['t']

function LegacyLinkFields({ initial, alias, editable, keep, expiry, copy, setLegacy, setExpiry, t }: {
  initial: Links; alias: string; editable: boolean; keep: boolean; expiry: string;
  copy: (value: string) => Promise<void>; setLegacy: (value: string) => void; setExpiry: (value: string) => void; t: Text
}) {
  return (
      <div className="space-y-2 border-t pt-4">
        <label htmlFor="legacy-url" className="text-sm font-medium">{t('subscriptionLinks.legacyAddress')}</label>
        <div className="flex gap-2">
          <Input id="legacy-url" type="url" dir="ltr" autoComplete="off" spellCheck={false} readOnly={!editable || keep}
            value={alias} onChange={e => setLegacy(e.target.value)} placeholder="https://old.example.com/sub/…" />
          <Button type="button" variant="outline" size="icon" disabled={!alias} aria-label={t('subscriptionLinks.copyOld')} onClick={() => void copy(alias)}><Copy /></Button>
          {editable && <Button type="button" variant="ghost" size="icon" disabled={!alias || keep} aria-label={t('subscriptionLinks.remove')}
            onClick={() => { setLegacy(''); setExpiry('') }}><Trash2 /></Button>}
        </div>
        <p className="text-muted-foreground text-sm">{t('subscriptionLinks.hint')}</p>
        {initial.legacy_url && initial.legacy_url !== alias.trim() && <p className="text-sm text-amber-700 dark:text-amber-400">{t('subscriptionLinks.replace')}</p>}
        {alias.trim() && <div className="grid gap-3 pt-2 sm:grid-cols-2">
          <label className="space-y-1 text-sm"><span>{t('subscriptionLinks.expiry')}</span>
            <Input type="datetime-local" value={expiry} readOnly={!editable} onChange={e => setExpiry(e.target.value)} />
          </label>
          <div className="text-sm"><p>{t('subscriptionLinks.last')}</p>
            <p className="text-muted-foreground mt-2">{alias === initial.legacy_url && initial.legacy_last_used_at ? new Date(initial.legacy_last_used_at).toLocaleString() : '—'}</p>
          </div>
        </div>}
      </div>
  )
}

function LinksForm({ initial: loaded, path, editable, close }: Omit<Props, 'uuid'> & { initial: Links; path: string }) {
  const { t } = useTranslation()
  const [initial] = useState(loaded)
  const [id, setId] = useState(initial.public_uuid)
  const [legacy, setLegacy] = useState(initial.legacy_url ?? '')
  const [expiry, setExpiry] = useState(localTime(initial.legacy_expires_at))
  const [retain, setRetain] = useState(false)
  const changing = id.trim().toLowerCase() !== initial.public_uuid
  const keep = changing && retain
  const alias = keep ? initial.url : legacy
  const dirty = changing || legacy.trim() !== (initial.legacy_url ?? '') || expiry !== localTime(initial.legacy_expires_at)
  const save = useMutation({
    mutationFn: () => fetcher<Links>(path, { method: 'PUT', retry: 0, body: {
      public_uuid: id.trim(),
      generation: initial.generation,
      legacy_url: keep ? null : legacy.trim() || null,
      legacy_expires_at: legacyExpiry(alias, expiry, initial.legacy_expires_at),
      keep_previous: keep,
    } }),
    onSuccess: () => { toast.success(t('subscriptionLinks.saved')); close() },
    onError: (error: Error & { status?: number }) => {
      toast.error(t(error.status === 409 ? 'subscriptionLinks.conflict' : error.status === 422 ? 'subscriptionLinks.invalid'
        : error.status === 503 ? 'subscriptionLinks.unavailable' : 'subscriptionRequestFailed'))
    },
  })
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      toast.success(t('subscriptionLinkCopied'))
    } catch { toast.error(t('subscriptionRequestFailed')) }
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (editable && dirty && !save.isPending) save.mutate()
  }
  return (
    <form className="min-w-0 space-y-4" onSubmit={submit}>
      <div className="space-y-2">
        <label htmlFor="current-url" className="text-sm font-medium">{t('subscriptionLinks.current')}</label>
        <div className="flex gap-2">
          <Input id="current-url" dir="ltr" readOnly value={initial.url} className="font-mono text-xs" />
          <Button type="button" size="icon" variant="outline" aria-label={t('subscriptionCopyLink')} onClick={() => void copy(initial.url)}><Copy /></Button>
        </div>
      </div>
      <div className="space-y-2">
        <label htmlFor="public-uuid" className="text-sm font-medium">{t('subscriptionLinks.publicId')}</label>
        <div className="flex gap-2">
          <Input id="public-uuid" required dir="ltr" className="font-mono text-xs" readOnly={!editable} value={id} onChange={e => setId(e.target.value)} />
          {editable && <Button type="button" variant="outline" onClick={() => setId(crypto.randomUUID())}><RefreshCw />{t('subscriptionLinks.generate')}</Button>}
        </div>
        {changing && <>
          <p className="text-sm text-amber-700 dark:text-amber-400">{t('subscriptionLinks.warning')}</p>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={keep} onChange={e => { setRetain(e.target.checked); setExpiry('') }} />{t('subscriptionLinks.keep')}</label>
        </>}
      </div>
      <LegacyLinkFields initial={initial} alias={alias} editable={editable} keep={keep} expiry={expiry}
        copy={copy} setLegacy={setLegacy} setExpiry={setExpiry} t={t} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>{t('cancel')}</Button>
        {editable && <Button type="submit" disabled={!dirty || save.isPending}>{t('save')}</Button>}
      </DialogFooter>
    </form>
  )
}
