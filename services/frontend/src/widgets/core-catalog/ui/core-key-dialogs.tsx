import { CopyButton } from '@/shared/ui/copy-button'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { VlessAdvancedGenerationModal, type VlessKeyVariant } from '@/features/core-editor'
import { type CoreKeyTools } from '../model/use-core-key-tools'

type DataFieldProps = {
  label: string
  value: string
  statusColor: string
  copiedMessage: string
  defaultMessage: string
}

const StatusIndicator = ({ color }: { color: string }) => <div className={`h-1.5 w-1.5 shrink-0 rounded-full ${color}`} aria-hidden="true" />

const SectionLabel = ({ children }: { children: React.ReactNode }) => <p className="text-muted-foreground truncate text-[10px] font-semibold tracking-wide sm:text-xs">{children}</p>

const CodeBlock = ({ value }: { value: string }) => (
  <div dir="ltr" className="group bg-background/80 relative min-w-0 flex-1 rounded-md border backdrop-blur-sm">
    <code className="block w-full min-w-0 overflow-x-auto px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-nowrap">{value}</code>
  </div>
)

const DataField = ({ label, value, statusColor, copiedMessage, defaultMessage }: DataFieldProps) => (
  <div className="space-y-1.5 sm:space-y-2">
    <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
      <StatusIndicator color={statusColor} />
      <SectionLabel>{label}</SectionLabel>
    </div>
    <div dir="ltr" className="flex min-w-0 items-center gap-2">
      <CodeBlock value={value} />
      <CopyButton value={value} icon="copy" copiedMessage={copiedMessage} defaultMessage={defaultMessage} className="h-8 w-8 shrink-0 text-xs sm:h-9 sm:w-9 sm:text-sm" />
    </div>
  </div>
)

function RealityKeyPairResult({ resultData }: { resultData: any }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-4">
      <DataField
        label={t('coreConfigModal.publicKey')}
        value={resultData.publicKey || ''}
        statusColor="bg-green-500"
        copiedMessage="coreConfigModal.publicKeyCopied"
        defaultMessage="coreConfigModal.copyPublicKey"
      />
      <DataField
        label={t('coreConfigModal.privateKey')}
        value={resultData.privateKey || ''}
        statusColor="bg-amber-500"
        copiedMessage="coreConfigModal.privateKeyCopied"
        defaultMessage="coreConfigModal.copyPrivateKey"
      />
    </div>
  )
}

function WireGuardKeyPairResult({ resultData }: { resultData: any }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-4">
      <DataField
        label={t('coreConfigModal.publicKey', { defaultValue: 'Public key' })}
        value={resultData.publicKey || ''}
        statusColor="bg-green-500"
        copiedMessage="coreConfigModal.publicKeyCopied"
        defaultMessage="coreConfigModal.copyPublicKey"
      />
      <DataField
        label={t('coreConfigModal.privateKey', { defaultValue: 'Private key' })}
        value={resultData.privateKey || ''}
        statusColor="bg-amber-500"
        copiedMessage="coreConfigModal.privateKeyCopied"
        defaultMessage="coreConfigModal.copyPrivateKey"
      />
    </div>
  )
}

function ShortIdResult({ resultData }: { resultData: any }) {
  const { t } = useTranslation()
  return (
    <DataField
      label={t('coreConfigModal.shortId')}
      value={resultData.shortId || ''}
      statusColor="bg-cyan-500"
      copiedMessage="coreConfigModal.shortIdCopied"
      defaultMessage="coreConfigModal.copyShortId"
    />
  )
}

function ShadowsocksResult({ resultData }: { resultData: any }) {
  const { t } = useTranslation()
  return (
    <div>
      <DataField
        label={t('coreConfigModal.shadowsocksPassword')}
        value={resultData.password || ''}
        statusColor="bg-orange-500"
        copiedMessage="coreConfigModal.shadowsocksPasswordCopied"
        defaultMessage="coreConfigModal.copyShadowsocksPassword"
      />
    </div>
  )
}

function MldsaResult({ resultData }: { resultData: any }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-4">
      <DataField
        label={t('coreConfigModal.mldsa65Seed')}
        value={resultData.seed || ''}
        statusColor="bg-blue-500"
        copiedMessage="coreConfigModal.mldsa65SeedCopied"
        defaultMessage="coreConfigModal.copyMldsa65Seed"
      />
      <DataField
        label={t('coreConfigModal.mldsa65Verify')}
        value={resultData.verify || ''}
        statusColor="bg-purple-500"
        copiedMessage="coreConfigModal.mldsa65VerifyCopied"
        defaultMessage="coreConfigModal.copyMldsa65Verify"
      />
      <p className="text-muted-foreground text-xs leading-relaxed">
        {t('coreConfigModal.mldsa65DestCertHint', {
          defaultValue:
            'Optional. Requires a matching seed+verify pair. The REALITY target should use a large (typically RSA) certificate — ECDSA targets often fail silently with no useful client/server logs.',
        })}
      </p>
    </div>
  )
}

function VlessResult({ resultData, selectedVlessVariant }: { resultData: any; selectedVlessVariant: VlessKeyVariant }) {
  const { t } = useTranslation()
  const currentValues = selectedVlessVariant === 'x25519' ? resultData.x25519 : resultData.mlkem768

  if (!currentValues) return null

  return (
    <div className="space-y-4">
      <DataField
        label={t('coreConfigModal.decryption')}
        value={currentValues.decryption}
        statusColor="bg-emerald-500"
        copiedMessage="coreConfigModal.decryptionCopied"
        defaultMessage="coreConfigModal.copyDecryption"
      />
      <DataField
        label={t('coreConfigModal.encryption')}
        value={currentValues.encryption}
        statusColor="bg-violet-500"
        copiedMessage="coreConfigModal.encryptionCopied"
        defaultMessage="coreConfigModal.copyEncryption"
      />
    </div>
  )
}

function KeyResultBody({ resultType, resultData, selectedVlessVariant }: CoreKeyTools) {
  switch (resultType) {
    case 'keyPair': return <RealityKeyPairResult resultData={resultData} />
    case 'wireguardKeyPair': return <WireGuardKeyPairResult resultData={resultData} />
    case 'shortId': return <ShortIdResult resultData={resultData} />
    case 'shadowsocksPassword': return <ShadowsocksResult resultData={resultData} />
    case 'mldsa65': return <MldsaResult resultData={resultData} />
    case 'vlessEncryption': return <VlessResult resultData={resultData} selectedVlessVariant={selectedVlessVariant} />
    default: return null
  }
}

function reopenVless(tools: CoreKeyTools) {
  if (tools.generatedVLESS?.options) tools.setVlessAdvancedSeed({ ...tools.generatedVLESS.options })
  tools.setIsVlessAdvancedModalOpen(true)
  tools.setIsResultsDialogOpen(false)
}

function regenerate(tools: CoreKeyTools) {
  switch (tools.resultType) {
    case 'keyPair': return tools.generatePrivateAndPublicKey()
    case 'wireguardKeyPair': return tools.generateWireGuardKeys()
    case 'shortId': return tools.generateShortId()
    case 'shadowsocksPassword': return tools.generateShadowsocksPassword(tools.selectedEncryptionMethod)
    case 'mldsa65': return tools.handleGenerateMldsa65()
    case 'vlessEncryption': return reopenVless(tools)
  }
}

function CoreKeyResultDialog({ tools }: { tools: CoreKeyTools }) {
  const { t } = useTranslation()
  const { resultType, resultData, isResultsDialogOpen, setIsResultsDialogOpen } = tools
  if (!resultType || !resultData) return null
  return (
    <Dialog open={isResultsDialogOpen} onOpenChange={setIsResultsDialogOpen}>
      <DialogContent className="max-h-[95vh] w-[95vw] max-w-2xl min-w-0 overflow-x-hidden overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-3.5 w-3.5 shrink-0 sm:h-5 sm:w-5" />
            <span className="truncate">{t('coreConfigModal.result', { defaultValue: 'Result' })}</span>
          </DialogTitle>
        </DialogHeader>
        <div className="max-h-[70vh] min-w-0 space-y-3 overflow-x-hidden overflow-y-auto pr-1 sm:space-y-4"><KeyResultBody {...tools} /></div>
        <DialogFooter>
          <div className="flex w-full gap-2 sm:w-auto">
            <Button
              variant="outline"
              onClick={() => void regenerate(tools)}
              className="h-8 w-full text-xs sm:h-10 sm:w-auto sm:text-sm"
            >
              {t('coreConfigModal.regenerate')}
            </Button>
            <Button onClick={() => setIsResultsDialogOpen(false)} className="h-8 w-full text-xs sm:h-10 sm:w-auto sm:text-sm">
              {t('close')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function CoreKeyDialogs({ tools }: { tools: CoreKeyTools }) {
  const { t } = useTranslation()
  const { isVlessAdvancedModalOpen, setIsVlessAdvancedModalOpen, vlessAdvancedSeed, selectedVlessVariant, setGeneratedVLESS, setSelectedVlessVariant, showResultDialog } = tools
  return (
    <>
      <VlessAdvancedGenerationModal
        open={isVlessAdvancedModalOpen}
        onOpenChange={setIsVlessAdvancedModalOpen}
        seedOptions={vlessAdvancedSeed}
        seedVariant={selectedVlessVariant}
        onSuccess={({ result, variant }) => {
          setGeneratedVLESS(result)
          setSelectedVlessVariant(variant)
          showResultDialog('vlessEncryption', result)
          toast.success(t('coreConfigModal.vlessEncryptionGenerated'))
        }}
      />
      <CoreKeyResultDialog tools={tools} />
    </>
  )
}
