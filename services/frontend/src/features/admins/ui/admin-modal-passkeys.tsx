import { AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { getDefaultPasskeyName } from '@/shared/lib/passkeys'
import { KeyRound, LoaderCircle, Plus, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { useAdminModalPasskeys } from '../model/use-admin-modal-passkeys'

export function AdminModalPasskeys({ model }: { model: ReturnType<typeof useAdminModalPasskeys> }) {
  const { t } = useTranslation()
  const {
    canRegisterPasskeys, passkeysLoading, passkeys, passkeyName, setPasskeyName, passkeyBusy, registerPasskey, removePasskey,
  } = model
  return (
    <AccordionItem className="rounded-md border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline" value="passkeys">
      <AccordionTrigger>
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4" />
          <span>{t('admins.passkeys', { defaultValue: 'Passkeys' })}</span>
          <span className="text-muted-foreground text-xs">{passkeysLoading ? '—' : passkeys.length}</span>
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-1 pt-1">
        <div className="bg-muted/20 flex flex-col gap-3 rounded-md border p-3">
          <div className="flex min-w-0 items-start gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold">{t('admins.passkeyDevicesTitle', { defaultValue: 'Sign-in devices' })}</p>
              <p className="text-muted-foreground mt-1 text-xs leading-5">
                {t('admins.passkeyDevicesHint', { defaultValue: 'Add multiple passkeys for this admin, such as a laptop, phone, or security key.' })}
              </p>
            </div>
          </div>
          {canRegisterPasskeys ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <label className="flex min-w-0 flex-1 flex-col gap-1"><span className="text-muted-foreground text-xs">{t('admins.passkeyName', { defaultValue: 'Device name' })}</span><Input value={passkeyName} onChange={event => setPasskeyName(event.target.value)} placeholder={getDefaultPasskeyName()} maxLength={128} autoComplete="off" className="h-9 w-full" /></label>
              <Button type="button" size="sm" className="w-full shrink-0 sm:w-auto" onClick={registerPasskey} disabled={passkeyBusy || passkeysLoading}>
                {passkeyBusy ? <LoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Plus className="mr-1.5 h-3.5 w-3.5" />}
                {t('admins.addPasskey', { defaultValue: 'Add passkey' })}
              </Button>
            </div>
          ) : (
            <p className="text-muted-foreground rounded-md border border-dashed px-3 py-2 text-xs">{t('admins.passkeyViewOnlyHint', { defaultValue: 'You can view and remove passkeys here. Only the admin can add a new passkey.' })}</p>
          )}
        </div>
        {passkeysLoading ? (
          <div className="mt-3 grid gap-2 sm:grid-cols-2"><div className="bg-muted/50 h-14 animate-pulse rounded-md" /><div className="bg-muted/50 h-14 animate-pulse rounded-md" /></div>
        ) : passkeys.length > 0 ? (
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {passkeys.map((passkey, index) => (
              <div key={passkey.id} className="bg-background group flex min-w-0 items-center justify-between gap-3 rounded-md border p-3 transition-colors hover:bg-muted/30">
                <div className="flex min-w-0 items-center gap-2.5">
                  <KeyRound className="text-primary h-4 w-4 shrink-0" />
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium">{passkey.name || `${t('admins.passkey', { defaultValue: 'Passkey' })} ${index + 1}`}</p>
                    <p className="text-muted-foreground text-[11px]">{t('admins.passkeyReady', { defaultValue: 'Ready for sign-in' })}</p>
                  </div>
                </div>
                <Button type="button" variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive h-8 shrink-0 px-2 text-xs opacity-70 transition-opacity group-hover:opacity-100" onClick={() => removePasskey(passkey.id)} disabled={passkeyBusy}>
                  <Trash2 className="mr-1.5 h-3.5 w-3.5" />{t('remove', { defaultValue: 'Remove' })}
                </Button>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-muted-foreground mt-3 rounded-lg border border-dashed px-3 py-4 text-center text-xs">
            {t('admins.passkeyEmptyHint', { defaultValue: 'No passkeys have been added yet.' })}
          </div>
        )}
      </AccordionContent>
    </AccordionItem>
  )
}
