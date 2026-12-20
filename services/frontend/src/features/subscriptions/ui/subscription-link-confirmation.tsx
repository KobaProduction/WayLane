import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

import { defaultExpiry, localTime, type LinkAction, type LinkChange } from '../model/link-draft'

type Props = {
  action: Exclude<LinkAction, 'bind'>
  pending: boolean
  cancel: () => void
  confirm: (change: LinkChange) => void
}

export function SubscriptionLinkConfirmation({ action, pending, cancel, confirm }: Props) {
  const { t } = useTranslation()
  const [expiry, setExpiry] = useState(defaultExpiry)
  const migrate = action === 'migrate'
  return <AlertDialog open onOpenChange={open => { if (!open && !pending) cancel() }}>
    <AlertDialogContent className="max-h-[90dvh] max-w-[calc(100%-1rem)] overflow-y-auto rounded-lg p-4 sm:max-w-lg sm:p-6">
      <AlertDialogHeader>
        <AlertDialogTitle>{t('subscriptionLinks.' + action)}</AlertDialogTitle>
        <AlertDialogDescription>{t('subscriptionLinks.' + action + 'Effect')}</AlertDialogDescription>
      </AlertDialogHeader>
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault()
        if (!pending) confirm({ action, expiry: migrate ? expiry : undefined })
      }}>
        {migrate && <label className="block space-y-1 text-sm">
          <span>{t('subscriptionLinks.expiry')}</span>
          <Input type="datetime-local" required min={localTime(new Date(Date.now() + 60000).toISOString())}
            value={expiry} disabled={pending} onChange={event => setExpiry(event.target.value)} />
        </label>}
        <AlertDialogFooter>
          <AlertDialogCancel type="button" disabled={pending}>{t('cancel')}</AlertDialogCancel>
          <Button type="submit" variant={migrate ? 'default' : 'destructive'} disabled={pending} isLoading={pending}>
            {t(migrate ? 'subscriptionLinks.confirm' : 'subscriptionLinks.' + action)}
          </Button>
        </AlertDialogFooter>
      </form>
    </AlertDialogContent>
  </AlertDialog>
}
