import { useCallback } from 'react'
import { Link, useBeforeUnload, useBlocker, useSearchParams } from 'react-router'
import PageHeader from '@/shared/ui/page-header'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/shared/ui/alert-dialog'
import {
  POLICY_LANGUAGES, RESPONSE_POLICY_TABS, ResponsePolicyEditor, useResponsePolicyEditor,
  type ResponsePolicyTab, type PolicyLanguage,
} from '@/features/subscriptions'

export default function SubscriptionResponsePoliciesPage() {
  const [params, setParams] = useSearchParams()
  const requestedTab = params.get('tab') as ResponsePolicyTab
  const requestedLanguage = params.get('lang') as PolicyLanguage
  const tab = RESPONSE_POLICY_TABS.includes(requestedTab) ? requestedTab : 'rules'
  const editor = useResponsePolicyEditor(POLICY_LANGUAGES.includes(requestedLanguage) ? requestedLanguage : 'ru')
  const { canRead, dirty, language, tc } = editor

  // Query-only changes are editor tabs; only leaving the workspace discards the draft.
  const navigationBlocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && currentLocation.pathname !== nextLocation.pathname,
  )
  useBeforeUnload(useCallback(event => {
    if (!dirty) return
    event.preventDefault()
    event.returnValue = ''
  }, [dirty]))

  function navigate(nextTab: ResponsePolicyTab, nextLanguage = language) {
    editor.changeLanguage(nextLanguage)
    const query = new URLSearchParams(params)
    if (nextTab === 'rules') query.delete('tab')
    else query.set('tab', nextTab)
    if (nextLanguage === 'ru') query.delete('lang')
    else query.set('lang', nextLanguage)
    setParams(query)
  }

  if (!canRead) return <p className="p-4 text-sm text-muted-foreground" role="alert">{tc('noAccess')}</p>
  return <div className="min-w-0 space-y-4" data-testid="subscription-response-policies">
    <PageHeader title="subscriptionResponsePolicy.title" description="subscriptionResponsePolicy.description" />
    <div className="space-y-4 px-4 pb-6">
      <nav className="flex flex-wrap items-center gap-3 text-sm" aria-label={tc('subsLink')}>
        <Link className="text-primary underline underline-offset-4" to="/subscriptions">{tc('subsLink')}</Link>
        <strong>{tc('policiesLink')}</strong>
        <Link className="text-primary underline underline-offset-4" to="/subscriptions/devices?tab=events">{tc('devicesLink')}</Link>
        <Link className="text-primary underline underline-offset-4" to="/settings/subscriptions">{tc('formatsLink')}</Link>
      </nav>
      <ResponsePolicyEditor model={editor} tab={tab} navigate={navigate} />
    </div>
    <AlertDialog open={navigationBlocker.state === 'blocked'} onOpenChange={open => { if (!open && navigationBlocker.state === 'blocked') navigationBlocker.reset() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tc('leaveTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{tc('leaveDesc')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => { if (navigationBlocker.state === 'blocked') navigationBlocker.reset() }}>{tc('keepEditing')}</AlertDialogCancel>
          <AlertDialogAction onClick={() => { if (navigationBlocker.state === 'blocked') navigationBlocker.proceed() }}>{tc('leaveConfirm')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}
