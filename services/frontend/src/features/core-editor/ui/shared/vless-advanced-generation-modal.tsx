import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { LoaderButton } from '@/shared/ui/loader-button'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { VlessEncryptionExplanationPopover } from './vless-encryption-explanation-popover'
import {
  createDefaultVlessOptions,
  DEFAULT_VLESS_PADDING,
  generateVlessEncryption,
  VLESS_ENCRYPTION_METHODS,
  VLESS_HANDSHAKE_OPTIONS,
  VLESS_RESUME_OPTIONS,
  type VlessBuilderOptions,
  type VlessEncryptionResult,
} from '@/entities/core-config'
import { Info, Key, Shield } from 'lucide-react'
import { useCallback, useEffect, useId, useState, type Dispatch, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

export type VlessKeyVariant = 'x25519' | 'mlkem768'

function mergeSeedOptions(seed: VlessBuilderOptions | undefined): VlessBuilderOptions {
  const base = createDefaultVlessOptions()
  if (!seed) return base
  return {
    handshakeMethod: seed.handshakeMethod,
    encryptionMethod: seed.encryptionMethod,
    serverTicket: seed.serverTicket,
    clientTicket: seed.clientTicket,
    serverPadding: seed.serverPadding,
    clientPadding: seed.clientPadding,
    includeServerPadding: seed.includeServerPadding,
    includeClientPadding: seed.includeClientPadding,
  }
}

export interface VlessAdvancedGenerationModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Snapshot when the dialog opens (e.g. last run’s options or inbound encryption). */
  seedOptions?: VlessBuilderOptions
  /** Initial authentication variant when the dialog opens. */
  seedVariant?: VlessKeyVariant
  onSuccess: (payload: { result: VlessEncryptionResult; variant: VlessKeyVariant }) => void
}

type VlessOptionProps = { options: VlessBuilderOptions; setOptions: Dispatch<SetStateAction<VlessBuilderOptions>> }

function VlessMethods({ options, setOptions }: VlessOptionProps) {
  const { t } = useTranslation()
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="flex flex-col gap-3">
        <Label>{t('coreConfigModal.vlessHandshakeLabel')}</Label>
        <Select value={options.handshakeMethod} onValueChange={value => setOptions(prev => ({ ...prev, handshakeMethod: value }))}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {VLESS_HANDSHAKE_OPTIONS.map(option => (
              <SelectItem key={option.value} value={option.value}>
                <span className="truncate">{option.label}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-1.5">
          <Label>{t('coreConfigModal.vlessEncryptionLabel')}</Label>
          <VlessEncryptionExplanationPopover />
        </div>
        <Select value={options.encryptionMethod} onValueChange={value => setOptions(prev => ({ ...prev, encryptionMethod: value }))}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {VLESS_ENCRYPTION_METHODS.map(method => (
              <SelectItem key={method.value} value={method.value}>
                <span className="truncate">{method.label}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}

function VlessTickets({ options, setOptions }: VlessOptionProps) {
  const { t } = useTranslation()
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="flex flex-col gap-3">
        <Label>{t('coreConfigModal.vlessServerTicket')}</Label>
        <Input value={options.serverTicket} placeholder="600s or 100-500s" className="h-9" onChange={event => setOptions(prev => ({ ...prev, serverTicket: event.target.value }))} />
      </div>

      <div className="flex flex-col gap-3">
        <Label>{t('coreConfigModal.vlessClientTicket')}</Label>
        <Select value={options.clientTicket} onValueChange={value => setOptions(prev => ({ ...prev, clientTicket: value }))}>
          <SelectTrigger className="h-9">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {VLESS_RESUME_OPTIONS.map(option => (
              <SelectItem key={option.value} value={option.value}>
                <span className="truncate">{t(option.translationKey, { defaultValue: option.label })}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}

function VlessPaddingField({ id, label, value, enabled, client = false, onToggle, onChange }: {
  id: string; label: string; value: string; enabled: boolean; client?: boolean
  onToggle: (value: boolean) => void; onChange: (value: string) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Checkbox id={id} checked={enabled} onCheckedChange={checked => onToggle(checked === true)} className="h-4 w-4" />
        <Label htmlFor={id} className="cursor-pointer text-xs font-medium">{label}</Label>
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="icon" className="h-4 w-4 p-0 hover:bg-transparent">
              <Info className="text-muted-foreground h-3.5 w-3.5" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-[280px] p-3 sm:w-[340px]" side="top" align="start" sideOffset={5}>
            <div className="space-y-1.5">
              <p className="text-muted-foreground text-[11px]">{t('coreConfigModal.vlessPaddingHint')}</p>
              {client && <p className="text-muted-foreground text-[11px]">{t('coreConfigModal.vlessClientPaddingHint')}</p>}
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <Input value={value} placeholder={DEFAULT_VLESS_PADDING} disabled={!enabled}
        className="h-8 text-xs" onChange={event => onChange(event.target.value)} />
    </div>
  )
}

function VlessPaddingFields({ options, setOptions, serverId, clientId }: VlessOptionProps & { serverId: string; clientId: string }) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-4">
      <Label>{t('coreConfigModal.padding', { defaultValue: 'Padding' })}</Label>
      <div className="grid gap-4 sm:grid-cols-2">
        <VlessPaddingField id={serverId} label={t('coreConfigModal.vlessServerPaddingToggle')}
          value={options.serverPadding} enabled={options.includeServerPadding}
          onToggle={checked => setOptions(prev => ({ ...prev, includeServerPadding: checked }))}
          onChange={serverPadding => setOptions(prev => ({ ...prev, serverPadding }))} />
        <VlessPaddingField id={clientId} label={t('coreConfigModal.vlessClientPaddingToggle')} client
          value={options.clientPadding} enabled={options.includeClientPadding}
          onToggle={checked => setOptions(prev => ({ ...prev, includeClientPadding: checked }))}
          onChange={clientPadding => setOptions(prev => ({ ...prev, clientPadding }))} />
      </div>
    </div>
  )
}

export function VlessAdvancedGenerationModal({ open, onOpenChange, seedOptions, seedVariant = 'x25519', onSuccess }: VlessAdvancedGenerationModalProps) {
  const { t } = useTranslation()
  const uid = useId()
  const serverPadId = `vless-srv-pad-${uid}`
  const clientPadId = `vless-cli-pad-${uid}`

  const [vlessOptions, setVlessOptions] = useState<VlessBuilderOptions>(() => createDefaultVlessOptions())
  const [selectedVariant, setSelectedVariant] = useState<VlessKeyVariant>('x25519')
  const [isGenerating, setIsGenerating] = useState(false)

  useEffect(() => {
    if (!open) return
    setVlessOptions(mergeSeedOptions(seedOptions))
    setSelectedVariant(seedVariant)
  }, [open, seedOptions, seedVariant])

  const handleVariantChange = useCallback((value: string) => {
    if (value === 'x25519' || value === 'mlkem768') setSelectedVariant(value)
  }, [])

  const runGenerate = async () => {
    try {
      setIsGenerating(true)
      const result = await generateVlessEncryption(vlessOptions)
      onSuccess({ result, variant: selectedVariant })
      onOpenChange(false)
    } catch {
      toast.error(t('coreConfigModal.vlessEncryptionGenerationFailed'))
    } finally {
      setIsGenerating(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="h-auto max-w-full sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5" />
            <span className="truncate">{t('coreConfigModal.vlessAdvancedSettings', { defaultValue: 'VLESS Advanced Settings' })}</span>
          </DialogTitle>
        </DialogHeader>
        <div className="-mr-4 max-h-[80dvh] space-y-5 overflow-y-auto px-2 pr-4 sm:max-h-[75dvh]">
          <div className="flex flex-col gap-3">
            <p className="text-xs">{t('coreConfigModal.chooseAuthentication')}</p>
            <Select value={selectedVariant} onValueChange={handleVariantChange}>
              <SelectTrigger className="h-9 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="x25519">
                  <span className="flex items-center gap-2">
                    <Key className="h-3.5 w-3.5" />
                    <span>{t('coreConfigModal.x25519Authentication')}</span>
                  </span>
                </SelectItem>
                <SelectItem value="mlkem768">
                  <span className="flex items-center gap-2">
                    <Shield className="h-3.5 w-3.5" />
                    <span>{t('coreConfigModal.mlkem768Authentication')}</span>
                  </span>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <VlessMethods options={vlessOptions} setOptions={setVlessOptions} />
          <VlessTickets options={vlessOptions} setOptions={setVlessOptions} />
          <VlessPaddingFields options={vlessOptions} setOptions={setVlessOptions} serverId={serverPadId} clientId={clientPadId} />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} size="sm" disabled={isGenerating}>
            {t('close')}
          </Button>
          <LoaderButton type="button" onClick={runGenerate} isLoading={isGenerating} loadingText={t('coreConfigModal.generatingVLESSEncryption')} size="sm">
            {t('coreConfigModal.generate')}
          </LoaderButton>
        </div>
      </DialogContent>
    </Dialog>
  )
}
