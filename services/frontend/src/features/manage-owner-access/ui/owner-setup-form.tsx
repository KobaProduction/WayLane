import { Alert, AlertDescription } from '@/shared/ui/alert'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { PasswordInput } from '@/shared/ui/password-input'
import { Tabs, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { ArrowLeft, CircleAlertIcon, RotateCcw, ShieldCheck, Trash2, UserRoundKey } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { useOwnerSetup } from '../model/use-owner-setup'

function OwnerSetupTabs({ mode, onChange }: { mode: string; onChange: (value: string) => void }) {
  const { t } = useTranslation()
  return (
    <Tabs value={mode} onValueChange={onChange} className="w-full">
      <TabsList className="grid h-auto w-full grid-cols-2 gap-1 p-1">
        <TabsTrigger value="create" className="h-8 gap-1 px-2 text-xs">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{t('setup.createOwnerShort', { defaultValue: 'Create' })}</span>
        </TabsTrigger>
        <TabsTrigger value="upgrade" className="h-8 gap-1 px-2 text-xs">
          <UserRoundKey className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{t('setup.upgradeOwnerShort', { defaultValue: 'Make owner' })}</span>
        </TabsTrigger>
        <TabsTrigger value="reset" className="h-8 gap-1 px-2 text-xs">
          <RotateCcw className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{t('setup.resetOwnerShort', { defaultValue: 'Reset' })}</span>
        </TabsTrigger>
        <TabsTrigger value="delete" className="h-8 gap-1 px-2 text-xs">
          <Trash2 className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{t('setup.deleteOwnerShort', { defaultValue: 'Delete' })}</span>
        </TabsTrigger>
      </TabsList>
    </Tabs>
  )
}

export function OwnerSetupForm({ model, switchToLogin }: { model: ReturnType<typeof useOwnerSetup>; switchToLogin: () => void }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const {
    registerOwner, handleOwnerSubmit, ownerErrors, ownerSetupMode, ownerSetupTitle,
    ownerSetupPending, ownerSetupSubmitDisabled, handleOwnerSetupModeChange, onOwnerSubmit,
  } = model
  return (
    <form className="mt-4 flex flex-col gap-2" onSubmit={handleOwnerSubmit(onOwnerSubmit)} autoComplete="off">
      <input type="hidden" {...registerOwner('mode')} />
      <OwnerSetupTabs mode={ownerSetupMode} onChange={handleOwnerSetupModeChange} />

      <Input
        className="py-5"
        placeholder={t('setup.tempKey', { defaultValue: 'Temp key' })}
        autoComplete="one-time-code"
        {...registerOwner('key')}
        error={t(ownerErrors?.key?.message as string)}
      />

      {(ownerSetupMode === 'create' || ownerSetupMode === 'upgrade') && (
        <Input
          className="py-5"
          placeholder={t('username', { defaultValue: 'Username' })}
          autoComplete="username"
          {...registerOwner('username')}
          error={t(ownerErrors?.username?.message as string)}
        />
      )}

      {(ownerSetupMode === 'create' || ownerSetupMode === 'reset') && (
        <>
          <PasswordInput
            className="py-5"
            placeholder={t('password', { defaultValue: 'Password' })}
            autoComplete="new-password"
            {...registerOwner('password')}
            error={t(ownerErrors?.password?.message as string)}
          />
          <PasswordInput
            className="py-5"
            placeholder={t('admins.passwordConfirm', { defaultValue: 'Confirm password' })}
            autoComplete="new-password"
            {...registerOwner('passwordConfirm')}
            error={t(ownerErrors?.passwordConfirm?.message as string)}
          />
        </>
      )}

      {ownerSetupMode === 'delete' && (
        <>
          <Input
            className="py-5"
            placeholder={t('setup.deleteConfirm', { defaultValue: 'Type DELETE to confirm' })}
            {...registerOwner('deleteConfirm')}
            error={t(ownerErrors?.deleteConfirm?.message as string)}
          />
          <Alert variant="destructive" className="mt-2 py-5">
            <CircleAlertIcon size="18px" />
            <AlertDescription className="leading-6">
              {t('setup.deleteWarning', {
                defaultValue: 'This action cannot be undone. The owner account will be permanently removed.',
              })}
            </AlertDescription>
          </Alert>
        </>
      )}

      <div className="mt-2 flex flex-col gap-2">
        <Button
          type="submit"
          variant={ownerSetupMode === 'delete' ? 'destructive' : 'default'}
          isLoading={ownerSetupPending}
          loadingText={ownerSetupTitle}
          disabled={ownerSetupSubmitDisabled}
          className="w-full"
        >
          {ownerSetupTitle}
        </Button>
        <Button type="button" variant="ghost" className="flex w-full items-center gap-2" onClick={switchToLogin}>
          <ArrowLeft className={dir === 'rtl' ? 'h-4 w-4 scale-x-[-1]' : 'h-4 w-4'} />
          <span>{t('login.backToLogin', { defaultValue: 'Back to login' })}</span>
        </Button>
      </div>
    </form>
  )
}
