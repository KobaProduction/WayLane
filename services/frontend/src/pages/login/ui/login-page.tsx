import { Network } from 'lucide-react'
import { Footer } from '@/shared/ui/footer'
import { Language } from '@/shared/ui/language'
import { ThemeToggle } from '@/shared/ui/theme-toggle'
import { OwnerSetupForm, useOwnerSetup } from '@/features/manage-owner-access'
import { SignInForm, useSignIn } from '@/features/sign-in'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

export default function LoginPage() {
  const { t } = useTranslation()
  // Keep the sign-in form state mounted while the owner's setup panel is open.
  const signIn = useSignIn()
  const [view, setView] = useState<'login' | 'setup'>('login')
  const ownerSetup = useOwnerSetup(() => setView('login'))

  return (
    <div className="flex min-h-screen w-full flex-col justify-between px-6 pb-10 pt-6">
      <div className="w-full">
        <div className="flex w-full items-center justify-between">
          <Language />
          <ThemeToggle />
        </div>
        <div className="flex w-full items-center justify-center">
          <div className="mt-6 w-full max-w-85">
            <div className="flex flex-col items-center gap-2">
              <Network className="h-20 w-20 object-contain" aria-label="WayLane" />
              <span className="text-2xl font-semibold">{view === 'login' ? t('login.loginYourAccount') : t('setup.ownerAccess', { defaultValue: 'Owner access' })}</span>
              <span className="text-center text-muted-foreground">
                {view === 'login'
                  ? t('login.welcomeBack')
                  : t('setup.ownerAccessDescription', {
                      defaultValue: 'Use a temporary setup key to create, promote, reset, or remove the owner account.',
                    })}
              </span>
            </div>

            <div className="mx-auto w-full max-w-75 pt-4">
              {view === 'login' ? (
                <SignInForm model={signIn} switchToSetup={() => { ownerSetup.restart(); setView('setup') }} />
              ) : (
                <OwnerSetupForm model={ownerSetup} switchToLogin={() => { ownerSetup.restart(); setView('login') }} />
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="mt-8">
        <Footer />
      </div>
    </div>
  )
}
