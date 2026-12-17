import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KeyRound, LoaderCircle, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import type { AdminDetails } from '@/shared/api/generated'
import { getDefaultPasskeyName } from '@/shared/lib/passkeys'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { DropdownMenuItem } from '@/shared/ui/dropdown-menu'
import { Input } from '@/shared/ui/input'
import { Skeleton } from '@/shared/ui/skeleton'
import { useOwnPasskeys } from '../model/use-own-passkeys'

export function SelfPasskeyDialog({ admin, compact = false }: { admin: AdminDetails; compact?: boolean }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const { busy, passkeys, passkeyName, setPasskeyName, addPasskey, removePasskey } = useOwnPasskeys(admin.id, open)

  return (
    <>
      {compact ? (
        <Button type="button" variant="outline" size="sm" className="w-full justify-start" onClick={() => setOpen(true)}>
          <KeyRound className="mr-2 h-4 w-4" />
          {t('admins.manageOwnPasskeys', { defaultValue: 'Manage my passkeys' })}
        </Button>
      ) : (
        <DropdownMenuItem onSelect={event => { event.preventDefault(); setOpen(true) }} className="cursor-pointer">
          <KeyRound className="mr-2 size-4" />
          {t('admins.manageOwnPasskeys', { defaultValue: 'Manage my passkeys' })}
        </DropdownMenuItem>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[calc(100dvh-1rem)] max-w-[calc(100vw-1rem)] overflow-y-auto p-4 sm:max-w-xl sm:p-6">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base sm:text-lg"><KeyRound className="text-primary h-4 w-4" />{t('admins.manageOwnPasskeys', { defaultValue: 'Manage my passkeys' })}</DialogTitle>
            <DialogDescription>{t('admins.passkeySelfServiceHint', { defaultValue: 'Add multiple devices so you can sign in without a password.' })}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="bg-muted/20 flex flex-col gap-3 rounded-md border p-3">
              <div className="flex items-center gap-3">
                <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-500" />
                <div>
                  <p className="text-sm font-semibold">{passkeys === null ? '—' : passkeys.length} {t('admins.passkeys', { defaultValue: 'Passkeys' })}</p>
                  <p className="text-muted-foreground text-xs">{t('admins.passkeyReady', { defaultValue: 'Ready for password-free sign-in' })}</p>
                </div>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <label className="flex min-w-0 flex-1 flex-col gap-1"><span className="text-muted-foreground text-xs">{t('admins.passkeyName', { defaultValue: 'Device name' })}</span><Input value={passkeyName} onChange={event => setPasskeyName(event.target.value)} placeholder={getDefaultPasskeyName()} maxLength={128} autoComplete="off" className="h-9 w-full" /></label>
                <Button type="button" size="sm" className="w-full sm:w-auto" onClick={addPasskey} disabled={busy || passkeys === null}>
                  {busy ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
                  {t('admins.addPasskey', { defaultValue: 'Add passkey' })}
                </Button>
              </div>
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between"><p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">{t('admins.passkeyDevicesTitle', { defaultValue: 'Sign-in devices' })}</p><span className="text-muted-foreground text-xs">{passkeys?.length ?? '—'}</span></div>
              {passkeys === null ? <div className="grid gap-2 sm:grid-cols-2"><Skeleton className="h-14" /><Skeleton className="h-14" /></div> : passkeys.length > 0 ? <div className="grid gap-2 sm:grid-cols-2">{passkeys.map((passkey, index) => (
                <div key={passkey.id} className="bg-muted/20 group flex min-w-0 items-center justify-between gap-3 rounded-md border p-3 transition-colors hover:bg-muted/40">
                  <div className="flex min-w-0 items-center gap-2.5"><KeyRound className="text-primary h-4 w-4 shrink-0" /><div className="min-w-0"><p className="truncate text-sm font-medium">{passkey.name || `${t('admins.passkey', { defaultValue: 'Passkey' })} ${index + 1}`}</p><p className="text-muted-foreground text-[11px]">{t('admins.passkeyReady', { defaultValue: 'Ready for sign-in' })}</p></div></div>
                  <Button type="button" variant="ghost" size="icon" className="text-muted-foreground hover:text-destructive h-8 w-8 shrink-0 opacity-70 transition-opacity group-hover:opacity-100" onClick={() => removePasskey(passkey.id)} disabled={busy} aria-label={t('remove', { defaultValue: 'Remove' })}><Trash2 className="h-4 w-4" /></Button>
                </div>
              ))}</div> : <div className="text-muted-foreground rounded-md border border-dashed px-4 py-6 text-center text-sm">{t('admins.passkeyEmptyHint', { defaultValue: 'No passkeys have been added yet.' })}</div>}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
