import { getAdminAccessErrorMessage } from '@/entities/administrator'
import { useCreateOwner, useDeleteOwner, useResetOwnerPassword, useUpgradeOwner } from '@/shared/api/generated'
import { zodResolver } from '@hookform/resolvers/zod'
import type { TFunction } from 'i18next'
import { useForm, type UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ownerSetupDefaults, ownerSetupSchema, type OwnerSetupMode, type OwnerSetupSchema } from './owner-setup'

const modeCopy = {
  create: { title: 'setup.createOwner', heading: 'Create owner', success: 'setup.ownerCreated', done: 'Owner created successfully' },
  upgrade: { title: 'setup.upgradeOwner', heading: 'Make admin owner', success: 'setup.ownerUpgraded', done: 'Admin promoted to owner successfully' },
  reset: { title: 'setup.resetOwner', heading: 'Reset owner password', success: 'setup.ownerReset', done: 'Owner password reset successfully' },
  delete: { title: 'setup.deleteOwner', heading: 'Delete owner', success: 'setup.ownerDeleted', done: 'Owner deleted successfully' },
} as const

function useOwnerRequests() {
  const create = useCreateOwner()
  const upgrade = useUpgradeOwner()
  const reset = useResetOwnerPassword()
  const remove = useDeleteOwner()
  return {
    actions: { create, upgrade, reset, remove },
    ownerSetupPending: create.isPending || upgrade.isPending || reset.isPending || remove.isPending,
  }
}

async function submitOwnerRequest(actions: ReturnType<typeof useOwnerRequests>['actions'], values: OwnerSetupSchema) {
  const { key, username, password } = values
  switch (values.mode) {
    case 'create': await actions.create.mutateAsync({ data: { key, username, password } }); return
    case 'upgrade': await actions.upgrade.mutateAsync({ data: { key, username } }); return
    case 'reset': await actions.reset.mutateAsync({ data: { key, password } }); return
    case 'delete': await actions.remove.mutateAsync({ params: { key } })
  }
}

function ownerFormControls(form: UseFormReturn<OwnerSetupSchema>, t: TFunction, ownerSetupPending: boolean) {
  const ownerSetupMode = form.watch('mode')
  const key = form.watch('key')
  const deleteConfirm = form.watch('deleteConfirm')
  const { title, heading } = modeCopy[ownerSetupMode]
  const handleOwnerSetupModeChange = (mode: string) => {
    form.reset(ownerSetupDefaults(mode as OwnerSetupMode))
    form.setValue('mode', mode as OwnerSetupMode)
    form.clearErrors()
  }
  return {
    ownerSetupMode, handleOwnerSetupModeChange,
    ownerSetupTitle: t(title, { defaultValue: heading }),
    ownerSetupSubmitDisabled: ownerSetupPending || (ownerSetupMode === 'delete' && (!key.trim() || deleteConfirm !== 'DELETE')),
  }
}

function ownerSubmitHandler(
  actions: ReturnType<typeof useOwnerRequests>['actions'], t: TFunction, restart: () => void, onSuccess: () => void,
) {
  return async (values: OwnerSetupSchema) => {
    try {
      await submitOwnerRequest(actions, values)
      const { success, done } = modeCopy[values.mode]
      toast.success(t(success, { defaultValue: done }))
      restart()
      onSuccess()
    } catch (error) {
      toast.error(t('error', { defaultValue: 'Error' }), { description: getAdminAccessErrorMessage(error) })
    }
  }
}

export function useOwnerSetup(onSuccess: () => void) {
  const { t } = useTranslation()
  const form = useForm<OwnerSetupSchema>({
    defaultValues: ownerSetupDefaults(),
    resolver: zodResolver(ownerSetupSchema),
  })
  const { actions, ownerSetupPending } = useOwnerRequests()
  const controls = ownerFormControls(form, t, ownerSetupPending)
  const restart = () => form.reset(ownerSetupDefaults())
  return {
    ...controls, ownerSetupPending, restart,
    registerOwner: form.register, handleOwnerSubmit: form.handleSubmit, ownerErrors: form.formState.errors,
    onOwnerSubmit: ownerSubmitHandler(actions, t, restart, onSuccess),
  }
}
