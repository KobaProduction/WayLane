import { hasPermission, type AdminDetails } from '@/entities/administrator'
import {
  deleteAdminPasskey as deleteForAdmin,
  adminPasskeyRegisterOptions as registrationOptionsForAdmin,
  listAdminPasskeys as listForAdmin,
  adminPasskeyRegisterVerify as registerForAdmin,
} from '@/shared/api/generated'
import { fromBase64Url, getDefaultPasskeyName, serializeCredential } from '@/shared/lib/passkeys'
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { toast } from 'sonner'
import type { AdminModalProps } from './admin-modal-types'

type Passkey = { id: number; name: string }
type AdminId = number | null | undefined

function useManagedPasskeyList(open: boolean, enabled: boolean, adminId: AdminId) {
  const [passkeys, setPasskeys] = useState<Passkey[]>([])
  const [passkeysLoading, setPasskeysLoading] = useState(false)
  useEffect(() => {
    setPasskeys([])
    if (!open || !enabled || adminId == null) {
      setPasskeysLoading(false)
      return
    }
    const controller = new AbortController()
    setPasskeysLoading(true)
    void listForAdmin(adminId, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setPasskeys(result) })
      .catch(() => { if (!controller.signal.aborted) setPasskeys([]) })
      .finally(() => { if (!controller.signal.aborted) setPasskeysLoading(false) })
    return () => controller.abort()
  }, [open, enabled, adminId])
  return { passkeys, setPasskeys, passkeysLoading }
}

async function registerAdminPasskey(adminId: number, name: string) {
  const options: any = await registrationOptionsForAdmin(adminId)
  options.challenge = fromBase64Url(options.challenge)
  options.user.id = fromBase64Url(options.user.id)
  options.excludeCredentials = options.excludeCredentials?.map((item: any) => ({ ...item, id: fromBase64Url(item.id) }))
  const credential = await navigator.credentials.create({ publicKey: options })
  if (!credential) throw new Error('No passkey was created')
  await registerForAdmin(adminId, { credential: serializeCredential(credential), name: name.trim() || getDefaultPasskeyName() })
  return listForAdmin(adminId)
}

interface PasskeyActionsOptions {
  passkeyAdminId: AdminId
  canRegisterPasskeys: boolean
  passkeyName: string
  t: TFunction
  setPasskeys: Dispatch<SetStateAction<Passkey[]>>
  setPasskeyBusy: (busy: boolean) => void
}

function registrationHandler({ passkeyAdminId: id, canRegisterPasskeys, passkeyName, t, setPasskeys, setPasskeyBusy }: PasskeyActionsOptions) {
  return async () => {
    if (id == null || !canRegisterPasskeys) return
    if (!window.PublicKeyCredential) {
      toast.error(t('admins.passkeyUnsupported', { defaultValue: 'Passkeys are not supported in this browser.' }))
      return
    }
    setPasskeyBusy(true)
    try {
      setPasskeys(await registerAdminPasskey(id, passkeyName))
      toast.success(t('admins.passkeyAdded', { defaultValue: 'Passkey added successfully' }))
    } catch (error: any) {
      toast.error(t('admins.passkeyAddFailed', { defaultValue: 'Could not add passkey' }), { description: error?.data?.detail || error?.message })
    } finally { setPasskeyBusy(false) }
  }
}

function removalHandler({ passkeyAdminId: id, t, setPasskeys, setPasskeyBusy }: PasskeyActionsOptions) {
  return async (passkeyId: number) => {
    if (id == null) return
    setPasskeyBusy(true)
    try {
      await deleteForAdmin(id, passkeyId)
      setPasskeys(current => current.filter(passkey => passkey.id !== passkeyId))
      toast.success(t('admins.passkeyRemoved', { defaultValue: 'Passkey removed' }))
    } catch (error: any) {
      toast.error(t('admins.passkeyRemoveFailed', { defaultValue: 'Could not remove passkey' }), { description: error?.data?.detail || error?.message })
    } finally { setPasskeyBusy(false) }
  }
}

export function editingOwnAdmin(props: AdminModalProps, current: AdminDetails | null, username: string) {
  return Boolean(props.editingAdmin && current && ((current.id != null && props.editingAdminId === current.id) || username === current.username))
}

function passkeyPermissions(props: AdminModalProps, current: AdminDetails | null) {
  const editingOwn = editingOwnAdmin(props, current, props.form.getValues('username'))
  const passkeyAdminId = props.editingAdminId ?? (editingOwn ? current?.id : null)
  const canManagePasskeys = Boolean(props.editingAdmin && passkeyAdminId != null && (editingOwn || hasPermission(current, 'admins', 'passkeys')))
  return { passkeyAdminId, canManagePasskeys, canRegisterPasskeys: canManagePasskeys && editingOwn }
}

export function useAdminModalPasskeys(props: AdminModalProps, current: AdminDetails | null) {
  const { t } = useTranslation()
  const permissions = passkeyPermissions(props, current)
  const { passkeys, setPasskeys, passkeysLoading } = useManagedPasskeyList(props.isDialogOpen, permissions.canManagePasskeys, permissions.passkeyAdminId)
  const [passkeyName, setPasskeyName] = useState('')
  const [passkeyBusy, setPasskeyBusy] = useState(false)
  const options = { ...permissions, t, passkeyName, setPasskeys, setPasskeyBusy }
  return {
    ...permissions, passkeys, passkeysLoading, passkeyName, setPasskeyName, passkeyBusy,
    registerPasskey: registrationHandler(options), removePasskey: removalHandler(options),
  }
}
