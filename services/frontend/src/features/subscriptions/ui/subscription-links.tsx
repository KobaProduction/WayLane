import { Copy, Link2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { useLegacyDraft, type Links } from '../model/link-draft'
import { useMigration, useSubscriptionLinks } from '../model/use-subscription-links'
import { SubscriptionLinkConfirmation } from './subscription-link-confirmation'

type Props = { uuid: string; editable: boolean }

export function SubscriptionLinks({ uuid, editable }: Props) {
  const { t } = useTranslation()
  const query = useSubscriptionLinks(uuid)
  if (query.isPending) return <p role="status">{t('loading')}</p>
  if (query.isError) return <p role="alert" className="text-sm text-destructive">
    {t((query.error as { status?: number }).status === 503 ? 'subscriptionLinks.unavailable' : 'subscriptionRequestFailed')}
  </p>
  return <LinksForm uuid={uuid} key={[uuid, query.data.generation, query.data.link_revision].join(':')} initial={query.data} editable={editable} />
}

function LinkAddress({ value, legacy = false, change }: { value: string; legacy?: boolean; change?: (value: string) => void }) {
  const { t } = useTranslation()
  const id = legacy ? 'legacy-url' : 'current-url'
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      toast.success(t('subscriptionLinkCopied'))
    } catch { toast.error(t('subscriptionRequestFailed')) }
  }
  return <div className="space-y-2">
    <label htmlFor={id} className="text-sm font-medium">{t(legacy ? 'subscriptionLinks.legacyAddress' : 'subscriptionLinks.current')}</label>
    <div className="flex items-center gap-2">
      <Input id={id} dir="ltr" type="url" readOnly={!change} autoComplete="off" spellCheck={false} value={value}
        onChange={event => change?.(event.target.value)} placeholder={legacy ? 'https://…' : undefined} className="min-w-0 font-mono text-xs" />
      <Button type="button" disabled={!value} size="icon-md" className="shrink-0" variant="outline" aria-label={t(legacy ? 'subscriptionLinks.copyOld' : 'subscriptionCopyLink')} onClick={() => void copy()}><Copy /></Button>
    </div>
  </div>
}

type FormProps = Props & { initial: Links }

function LinksForm({ uuid, initial, editable }: FormProps) {
  const { t } = useTranslation()
  const { dialog, open, save } = useMigration(uuid, initial)
  const { input, setInput, expiry, setExpiry, url, changed, canSave, reset } = useLegacyDraft(initial)
  const invalid = (save.error as { status?: number } | null)?.status === 422
  const bind = () => save.mutate({ action: 'bind', url, expiry })
  function submit() {
    if (initial.legacy_url && changed) open('replace')
    else bind()
  }
  return <>
    <fieldset className="min-w-0 space-y-4" disabled={save.isPending}>
      <LinkAddress value={initial.url} />
      <div className="space-y-1">
        <label htmlFor="public-uuid" className="text-muted-foreground text-xs">{t('subscriptionLinks.publicId')}</label>
        <Input id="public-uuid" dir="ltr" className="min-w-0 font-mono text-xs" readOnly value={initial.public_uuid} />
      </div>
      {(editable || initial.legacy_url) && <div className="min-w-0 space-y-3 border-t pt-4">
        <LinkAddress value={input} legacy change={editable ? value => { setInput(value); save.reset() } : undefined} />
        {editable && !initial.legacy_url && !url && <p className="text-muted-foreground text-sm">{t('subscriptionLinks.manualHint')}</p>}
        {initial.legacy_url && !changed && !initial.legacy_active && <p className="text-sm text-destructive">{t('subscriptionLinks.inactive')}</p>}
        {(url || initial.legacy_url) && <LegacyDetails initial={initial} changed={changed} editable={editable} expiry={expiry}
          onChange={value => { setExpiry(value); save.reset() }} />}
        {(invalid || url === initial.url) && <p role="alert" className="text-sm text-destructive">
          {t(url === initial.url ? 'subscriptionLinks.sameAddress' : 'subscriptionLinks.invalid')}
        </p>}
        {editable && <LegacyActions linked={!!initial.legacy_url} changed={changed} canSave={canSave}
          cancel={() => { reset(); save.reset() }} open={open} submit={submit} />}
      </div>}
    </fieldset>
    {dialog && <SubscriptionLinkConfirmation action={dialog} pending={save.isPending} cancel={() => open(null)}
      confirm={change => change.action === 'replace' ? bind() : save.mutate(change)} />}
  </>
}

function LegacyActions({ linked, changed, canSave, cancel, open, submit }: {
  linked: boolean; changed: boolean; canSave: boolean; cancel: () => void
  open: (action: 'remove' | 'migrate') => void; submit: () => void
}) {
  const { t } = useTranslation()
  return <div className="flex flex-wrap items-center justify-between gap-2">
    {changed && <Button type="button" variant="outline" onClick={cancel}>{t('cancel')}</Button>}
    {!changed && linked && <Button type="button" variant="outline" className="text-destructive" onClick={() => open('remove')}>
      {t('subscriptionLinks.remove')}
    </Button>}
    {!changed && !linked && <Button type="button" variant="outline" onClick={() => open('migrate')}>
      <Link2 />{t('subscriptionLinks.migrate')}
    </Button>}
    <Button type="button" disabled={!canSave} onClick={submit}>{t(linked ? 'save' : 'subscriptionLinks.bind')}</Button>
  </div>
}

function LegacyDetails({ initial, changed, editable, expiry, onChange }: {
  initial: Links; changed: boolean; editable: boolean; expiry: string; onChange: (value: string) => void
}) {
  const { t, i18n } = useTranslation()
  return <div className="grid gap-3 text-sm sm:grid-cols-2">
    <label className="min-w-0 space-y-1"><span>{t('subscriptionLinks.expiry')}</span>
      <Input type="datetime-local" value={expiry} readOnly={!editable} onChange={event => onChange(event.target.value)} />
    </label>
    {!changed && <div><p>{t('subscriptionLinks.last')}</p>
      <p className="text-muted-foreground mt-2">{initial.legacy_last_used_at ? new Date(initial.legacy_last_used_at).toLocaleString(i18n.language) : '—'}</p>
    </div>}
  </div>
}
