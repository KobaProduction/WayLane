import useDirDetection from '@/shared/lib/use-dir-detection'
import { Label } from '@/shared/ui/label'
import { LoaderButton } from '@/shared/ui/loader-button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { canGenerateShadowsocksPassword, SHADOWSOCKS_PASSWORD_GENERATION_METHODS } from '@/entities/core-config'
import { useTranslation } from 'react-i18next'
import { type CoreKeyTools } from '../model/use-core-key-tools'

interface CoreGenerationActionProps {
  onClick: () => void
  isLoading: boolean
  loadingText: string
  label: string
  hasResult: boolean
  wide?: boolean
}

function CoreGenerationAction({ onClick, isLoading, loadingText, label, hasResult, wide }: CoreGenerationActionProps) {
  const sizeClass = wide ? 'col-span-2 ' : ''
  return (
    <LoaderButton type="button" onClick={onClick} isLoading={isLoading} loadingText={loadingText}
      className={sizeClass + 'h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11'}>
      <span className="flex items-center gap-2 truncate">
        {hasResult && <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-green-500 ring-2 ring-green-500/20" />}
        {label}
      </span>
    </LoaderButton>
  )
}

function RealityGenerationTab({ tools }: { tools: CoreKeyTools }) {
  const { t } = useTranslation()
  const { viewKeyPair, viewShortId, viewMldsa65, isGeneratingKeyPair, isGeneratingShortId, isGeneratingMldsa65, generatedKeyPair, generatedShortId, generatedMldsa65 } = tools
  return (
    <TabsContent value="reality" className="animate-in fade-in-50 mt-3 space-y-3 duration-300">
      {/* Action Buttons */}
      <div className="grid gap-2 sm:grid-cols-2 sm:gap-3">
        <CoreGenerationAction onClick={viewKeyPair} isLoading={isGeneratingKeyPair} loadingText={t('coreConfigModal.generatingKeyPair')}
          label={t('coreConfigModal.generateKeyPair')} hasResult={Boolean(generatedKeyPair)} />

        <CoreGenerationAction onClick={viewShortId} isLoading={isGeneratingShortId} loadingText={t('coreConfigModal.generatingShortId')}
          label={t('coreConfigModal.generateShortId')} hasResult={Boolean(generatedShortId)} />

        <CoreGenerationAction onClick={viewMldsa65} isLoading={isGeneratingMldsa65} loadingText={t('coreConfigModal.generatingMldsa65')}
          label={t('coreConfigModal.generateMldsa65')} hasResult={Boolean(generatedMldsa65)} wide />
      </div>
    </TabsContent>
  )
}

function ShadowsocksGenerationTab({ tools }: { tools: CoreKeyTools }) {
  const { t } = useTranslation()
  const { selectedEncryptionMethod, setSelectedEncryptionMethod, setGeneratedShadowsocksPassword, viewShadowsocksPassword, isGeneratingShadowsocksPassword, generatedShadowsocksPassword } = tools
  return (
    <TabsContent value="shadowsocks" className="animate-in fade-in-50 mt-3 space-y-3 duration-300">
      {/* Encryption Method Selector */}
      <div className="space-y-2.5">
        <Label className="text-muted-foreground text-xs font-semibold tracking-wide">
          {t('coreConfigModal.shadowsocksEncryptionMethod', { defaultValue: 'Encryption Method' })}
        </Label>
        <Select
          value={selectedEncryptionMethod}
          onValueChange={value => {
            setSelectedEncryptionMethod(value)
            setGeneratedShadowsocksPassword(null)
          }}
        >
          <SelectTrigger className="h-9">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SHADOWSOCKS_PASSWORD_GENERATION_METHODS.map(method => (
              <SelectItem key={method} value={method}>
                {method}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {canGenerateShadowsocksPassword(selectedEncryptionMethod) && (
        <CoreGenerationAction onClick={viewShadowsocksPassword} isLoading={isGeneratingShadowsocksPassword} loadingText={t('coreConfigModal.generatingShadowsocksPassword')}
          label={t('coreConfigModal.generateShadowsocksPassword')} hasResult={Boolean(generatedShadowsocksPassword)} />
      )}
    </TabsContent>
  )
}

function VlessGenerationTab({ tools }: { tools: CoreKeyTools }) {
  const { t } = useTranslation()
  const { viewVLESS, generatedVLESS } = tools
  return (
    <TabsContent value="vless" className="animate-in fade-in-50 mt-3 space-y-3 duration-300">
      {/* VLESS Buttons */}
      <LoaderButton type="button" onClick={viewVLESS} className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11" isLoading={false}>
        <span className="flex items-center gap-2 truncate">
          {generatedVLESS && <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-green-500 ring-2 ring-green-500/20" />}
          {t('coreConfigModal.generateVLESSEncryption')}
        </span>
      </LoaderButton>
    </TabsContent>
  )
}

export function CoreGenerationTabs({ tools }: { tools: CoreKeyTools }) {
  const dir = useDirDetection()
  return (
  <Tabs dir={dir} defaultValue="reality" className="w-full pb-6">
    {/* Enhanced TabsList with Text Overflow */}
    <TabsList dir="ltr" className="bg-muted/50 grid h-auto w-full grid-cols-3 gap-1 p-1">
      <TabsTrigger
        value="reality"
        className="data-[state=active]:bg-background min-w-0 truncate px-2 py-2.5 text-xs font-medium transition-all data-[state=active]:shadow-sm sm:text-sm"
      >
        Reality
      </TabsTrigger>

      <TabsTrigger
        value="shadowsocks"
        className="data-[state=active]:bg-background min-w-0 truncate px-2 py-2.5 text-xs font-medium transition-all data-[state=active]:shadow-sm sm:text-sm"
      >
        ShadowSocks
      </TabsTrigger>

      <TabsTrigger
        value="vless"
        className="data-[state=active]:bg-background min-w-0 truncate px-2 py-2.5 text-xs font-medium transition-all data-[state=active]:shadow-sm sm:text-sm"
      >
        VLESS
      </TabsTrigger>
    </TabsList>
      <RealityGenerationTab tools={tools} />
      <ShadowsocksGenerationTab tools={tools} />
      <VlessGenerationTab tools={tools} />
    </Tabs>
  )
}
