import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { RadioTower, Server, ShieldAlert, Copy, CheckCircle2 } from 'lucide-react'
import { toast } from 'sonner'
import { $fetch } from '@/shared/api/http'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'

type OnboardingMode = 'classic' | 'discovery'

type NodeOnboardingDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: () => void
}

type DirectToken = { node_uuid: string; node_token: string }

function OneTimeNodeToken({ direct, copy }: { direct: DirectToken; copy: () => void }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-4" role="status">
      <p className="flex items-center gap-2 text-sm font-medium"><CheckCircle2 className="h-4 w-4" />{t('nodes.tokenReady')}</p>
      <p className="break-all text-xs text-muted-foreground">{t('nodes.onboardingNodeId', { uuid: direct.node_uuid })}</p>
      <Label htmlFor="node-onboarding-token">NODE_TOKEN</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input id="node-onboarding-token" value={direct.node_token} readOnly autoComplete="off"
          onFocus={event => event.target.select()} className="min-w-0 flex-1 font-mono text-xs" />
        <Button type="button" variant="outline" onClick={() => void copy()}>
          <Copy className="mr-2 h-4 w-4" />{t('nodes.copyToken')}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">{t('nodes.tokenOnceWarning')}</p>
    </div>
  )
}

type DiscardAction = 'close' | 'discovery'

function DiscardNodeToken({ open, cancel, discard }: { open: boolean; cancel: () => void; discard: () => void }) {
  const { t } = useTranslation()
  return <AlertDialog open={open} onOpenChange={next => { if (!next) cancel() }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{t('nodes.details.discardTokenTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{t('nodes.discardTokenConfirm')}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{t('nodes.blazecore.cancel')}</AlertDialogCancel>
        <AlertDialogAction onClick={discard}>{t('nodes.details.discardToken')}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

type ModePicker = { mode: OnboardingMode; busy: boolean; onDiscovery: () => void; onClassic: () => void }

function NodeRegistrationModes({ mode, busy, onDiscovery, onClassic }: ModePicker) {
  const { t } = useTranslation()
  return (
    <div className="grid gap-3 sm:grid-cols-2" role="group" aria-label={t('nodes.registrationMode')}>
      <button type="button" disabled={busy} aria-pressed={mode === 'discovery'}
        className={`flex min-h-24 items-start gap-3 rounded-lg border p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-primary ${mode === 'discovery' ? 'border-primary bg-primary/5' : 'hover:bg-muted/40'}`}
        onClick={onDiscovery}>
        <RadioTower className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
        <span><strong className="block text-sm">{t('nodes.discoveryModeTitle')}</strong>
          <span className="text-muted-foreground mt-1 block text-xs">{t('nodes.discoveryModeDescription')}</span></span>
      </button>
      <button type="button" disabled={busy} aria-pressed={mode === 'classic'}
        className={`flex min-h-24 items-start gap-3 rounded-lg border p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-primary ${mode === 'classic' ? 'border-primary bg-primary/5' : 'hover:bg-muted/40'}`}
        onClick={onClassic}>
        <Server className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
        <span><strong className="block text-sm">{t('nodes.classicModeTitle')}</strong>
          <span className="text-muted-foreground mt-1 block text-xs">{t('nodes.classicModeDescription')}</span></span>
      </button>
    </div>
  )
}

export default function NodeOnboardingDialog({ open, onOpenChange, onCreated }: NodeOnboardingDialogProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [mode, setMode] = useState<OnboardingMode>('discovery')
  const [discardAction, setDiscardAction] = useState<DiscardAction | null>(null)
  const [direct, setDirect] = useState<DirectToken | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const dialogSession = useRef(0)
  const requestInFlight = useRef(false)

  useLayoutEffect(() => {
    if (!open) {
      setDirect(null)
      setDiscardAction(null)
      setMode('discovery')
      setError('')
    }
    return () => { dialogSession.current += 1 }
  }, [open])

  const changeOpen = (next: boolean) => {
    if (!next && requestInFlight.current) return
    if (!next && direct) return setDiscardAction('close')
    onOpenChange(next)
  }

  const discard = () => {
    if (discardAction === 'close') onOpenChange(false)
    if (discardAction === 'discovery') setMode('discovery')
    setDirect(null)
    setDiscardAction(null)
  }

  const selectDiscovery = () => { if (direct) setDiscardAction('discovery'); else setMode('discovery') }

  const createClassic = async () => {
    if (requestInFlight.current || !open) return
    const session = dialogSession.current
    requestInFlight.current = true
    setBusy(true)
    setError('')
    try {
      const reply = await $fetch<DirectToken>('/api/node-registry/classic', { method: 'POST', retry: 0 })
      if (session === dialogSession.current) {
        setDirect(reply)
        toast.success(t('nodes.classicCreated'))
      }
      onCreated()
    } catch { if (session === dialogSession.current) setError(t('nodes.onboardingFailed')) }
    finally { requestInFlight.current = false; setBusy(false) }
  }

  const goToTokens = () => {
    onOpenChange(false)
    navigate('/nodes/tokens')
  }

  const copy = async () => {
    if (!direct) return
    try {
      await navigator.clipboard.writeText('NODE_TOKEN=' + direct.node_token)
      toast.success(t('nodes.tokenCopied'))
    } catch { toast.error(t('nodes.copyUnavailable')) }
  }

  return (
    <>
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent showCloseButton={!busy} className="max-h-[90vh] w-[calc(100vw-1.5rem)] max-w-2xl overflow-y-auto p-5 sm:p-6">
        <DialogHeader>
          <DialogTitle>{t('nodes.onboardingTitle')}</DialogTitle>
          <DialogDescription>{t('nodes.onboardingDescription')}</DialogDescription>
        </DialogHeader>
        <NodeRegistrationModes mode={mode} busy={busy} onDiscovery={selectDiscovery} onClassic={() => setMode('classic')} />
        {direct && mode === 'classic' ? (
          <OneTimeNodeToken direct={direct} copy={() => void copy()} />
        ) : mode === 'discovery' ? (
          <div className="space-y-3 rounded-md border p-4">
            <p className="text-muted-foreground text-sm">{t('nodes.tokens.discoverySetupHint')}</p>
            <Button type="button" onClick={goToTokens}>{t('nodes.tokens.openTab')}</Button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-muted-foreground text-sm">{t('nodes.classicSetupExplanation')}</p>
            <Button type="button" disabled={busy} onClick={() => void createClassic()}>{t('nodes.createClassic')}</Button>
          </div>
        )}
        {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
        <div className="flex items-start gap-2 rounded-md bg-muted/40 p-3 text-xs text-muted-foreground">
          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden />
          <p>{t('nodes.onboardingDeployHint')}</p>
        </div>
      </DialogContent>
    </Dialog>
    <DiscardNodeToken open={open && discardAction !== null} cancel={() => setDiscardAction(null)} discard={discard} />
    </>
  )
}
