import { Alert, AlertDescription } from '@/shared/ui/alert'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { LoaderButton } from '@/shared/ui/loader-button'
import { PasswordInput } from '@/shared/ui/password-input'
import { getAdminAccessErrorMessage } from '@/entities/administrator'
import { CircleAlertIcon, KeyRound, LogInIcon, ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { useSignIn } from '../model/use-sign-in'

export function SignInForm({ model, switchToSetup }: { model: ReturnType<typeof useSignIn>; switchToSetup: () => void }) {
  const { t } = useTranslation()
  const { register, errors, handleSubmit, handleLogin, error, loading, handlePasskeyLogin, passkeyLoading } = model
  return (
    <form onSubmit={handleSubmit(handleLogin)} autoComplete="on">
      <div className="mt-4 flex flex-col gap-y-2">
        <Input className="py-5" placeholder={t('username')} autoComplete="username" {...register('username')} error={t(errors?.username?.message as string)} />
        <PasswordInput className="py-5" placeholder={t('password')} allowBrowserSave {...register('password')} error={t(errors?.password?.message as string)} />
        {error && error.data && (
          <Alert className="mt-2" variant="destructive">
            <CircleAlertIcon size="18px" />
            <AlertDescription>{getAdminAccessErrorMessage(error)}</AlertDescription>
          </Alert>
        )}
        <div className="mt-2 flex flex-col gap-2">
          <LoaderButton isLoading={loading} type="submit" className="flex w-full items-center gap-2">
            <LogInIcon size="18px" />
            <span>{t('login')}</span>
          </LoaderButton>
          <Button type="button" variant="outline" className="flex w-full items-center gap-2" onClick={handlePasskeyLogin} disabled={passkeyLoading}>
            <KeyRound className="h-4 w-4" />
            <span>{t('login.usePasskey', { defaultValue: 'Use a passkey' })}</span>
          </Button>
          <Button type="button" variant="ghost" className="text-muted-foreground hover:text-foreground mt-1 flex w-full items-center gap-2 text-xs" onClick={switchToSetup}>
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>{t('setup.ownerAccess', { defaultValue: 'Owner access' })}</span>
          </Button>
        </div>
      </div>
    </form>
  )
}
