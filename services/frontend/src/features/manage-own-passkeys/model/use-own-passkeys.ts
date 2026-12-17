import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { toast } from 'sonner'
import {
  deleteAdminPasskey as deleteAdminPasskeyForAdmin,
  adminPasskeyRegisterOptions as getAdminPasskeyRegistrationOptionsForAdmin,
  listAdminPasskeys as getAdminPasskeysForAdmin,
  adminPasskeyRegisterVerify as registerAdminPasskeyForAdmin,
} from '@/shared/api/generated'
import { fromBase64Url, getDefaultPasskeyName, serializeCredential } from '@/shared/lib/passkeys'

type Passkey = { id: number; name: string }
type SetPasskeys = Dispatch<SetStateAction<Passkey[] | null>>
type AdminId = number | null | undefined

function useOwnPasskeyList(adminId: AdminId, open: boolean) {
  const [passkeys, setPasskeys] = useState<Passkey[] | null>(null)
  useEffect(() => {
    if (!open || adminId == null) return
    setPasskeys(null)
    void getAdminPasskeysForAdmin(adminId).then(setPasskeys).catch(() => setPasskeys([]))
  }, [open, adminId])
  return { passkeys, setPasskeys }
}

async function createOwnPasskey(adminId: number, name: string) {
  const options: any = await getAdminPasskeyRegistrationOptionsForAdmin(adminId)
  options.challenge = fromBase64Url(options.challenge)
  options.user.id = fromBase64Url(options.user.id)
  options.excludeCredentials = options.excludeCredentials?.map((item: any) => ({ ...item, id: fromBase64Url(item.id) }))
  const credential = await navigator.credentials.create({ publicKey: options })
  if (!credential) throw new Error('No passkey was created')
  await registerAdminPasskeyForAdmin(adminId, {
    credential: serializeCredential(credential), name: name.trim() || getDefaultPasskeyName(),
  })
  return getAdminPasskeysForAdmin(adminId)
}

function registerHandler(adminId: AdminId, name: string, setPasskeys: SetPasskeys, setBusy: (busy: boolean) => void, t: TFunction) {
  return async () => {
    if (adminId == null || !window.PublicKeyCredential) {
      toast.error(t('admins.passkeyUnsupported', { defaultValue: 'Passkeys are not supported in this browser.' }))
      return
    }
    setBusy(true)
    try {
      setPasskeys(await createOwnPasskey(adminId, name))
      toast.success(t('admins.passkeyAdded', { defaultValue: 'Passkey added successfully' }))
    } catch (error: any) {
      toast.error(t('admins.passkeyAddFailed', { defaultValue: 'Could not add passkey' }), { description: error?.data?.detail || error?.message })
    } finally { setBusy(false) }
  }
}

function removeHandler(adminId: AdminId, setPasskeys: SetPasskeys, setBusy: (busy: boolean) => void, t: TFunction) {
  return async (passkeyId: number) => {
    if (adminId == null) return
    setBusy(true)
    try {
      await deleteAdminPasskeyForAdmin(adminId, passkeyId)
      setPasskeys(current => current ? current.filter(passkey => passkey.id !== passkeyId) : current)
      toast.success(t('admins.passkeyRemoved', { defaultValue: 'Passkey removed' }))
    } catch (error: any) {
      toast.error(t('admins.passkeyRemoveFailed', { defaultValue: 'Could not remove passkey' }), { description: error?.data?.detail || error?.message })
    } finally { setBusy(false) }
  }
}

export function useOwnPasskeys(adminId: AdminId, open: boolean) {
  const { t } = useTranslation()
  const { passkeys, setPasskeys } = useOwnPasskeyList(adminId, open)
  const [busy, setBusy] = useState(false)
  const [passkeyName, setPasskeyName] = useState('')
  return {
    busy, passkeys, passkeyName, setPasskeyName,
    addPasskey: registerHandler(adminId, passkeyName, setPasskeys, setBusy, t),
    removePasskey: removeHandler(adminId, setPasskeys, setBusy, t),
  }
}
