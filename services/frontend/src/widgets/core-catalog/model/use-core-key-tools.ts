import { canGenerateShadowsocksPassword, generateShadowsocksPassword as kitGenerateShadowsocksPassword, SHADOWSOCKS_PASSWORD_GENERATION_METHODS, type VlessBuilderOptions, generateMldsa65, generateWireGuardKeyPair } from '@/entities/core-config'
import { encodeURLSafe } from '@stablelib/base64'
import { generateKeyPair } from '@stablelib/x25519'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { type VlessKeyVariant } from '@/features/core-editor'
import { type ShowCoreResult } from './core-modal-model'
import { type TFunction } from 'i18next'

function useCoreResult() {
  const [isResultsDialogOpen, setIsResultsDialogOpen] = useState(false)
  const [resultType, setResultType] = useState<string | null>(null)
  const [resultData, setResultData] = useState<any>(null)
  const showResultDialog = useCallback((type: string, data: any) => {
    setResultType(type)
    setResultData(data)
    setIsResultsDialogOpen(true)
  }, [])
  const resetResult = useCallback(() => {
    setIsResultsDialogOpen(false)
    setResultType(null)
    setResultData(null)
  }, [])
  return { isResultsDialogOpen, setIsResultsDialogOpen, resultType, resultData, showResultDialog, resetResult }
}

function createGeneratePrivateAndPublicKey(setIsGeneratingKeyPair: (value: boolean) => void, setGeneratedKeyPair: (value: { publicKey: string; privateKey: string }) => void, showResultDialog: ShowCoreResult, t: TFunction) {
  return async () => {
    try {
      setIsGeneratingKeyPair(true)
      const keyPair = generateKeyPair()
      const formattedKeyPair = {
        privateKey: encodeURLSafe(keyPair.secretKey).replace(/=/g, '').replace(/\n/g, ''),
        publicKey: encodeURLSafe(keyPair.publicKey).replace(/=/g, '').replace(/\n/g, ''),
      }
      setGeneratedKeyPair(formattedKeyPair)
      showResultDialog('keyPair', formattedKeyPair)
      toast.success(t('coreConfigModal.keyPairGenerated'))
    } catch (error) {
      toast.error(t('coreConfigModal.keyPairGenerationFailed'))
    } finally {
      setIsGeneratingKeyPair(false)
    }
  }
}

function useRealityKeyPair(showResultDialog: ShowCoreResult) {
  const { t } = useTranslation()
  const [isGeneratingKeyPair, setIsGeneratingKeyPair] = useState(false)
  const [generatedKeyPair, setGeneratedKeyPair] = useState<{ publicKey: string; privateKey: string } | null>(null)
  const generatePrivateAndPublicKey = createGeneratePrivateAndPublicKey(setIsGeneratingKeyPair, setGeneratedKeyPair, showResultDialog, t)
  const viewKeyPair = () => {
    if (generatedKeyPair) {
      showResultDialog('keyPair', generatedKeyPair)
    } else {
      generatePrivateAndPublicKey()
    }
  }
  return { isGeneratingKeyPair, generatedKeyPair, viewKeyPair, generatePrivateAndPublicKey }
}

function createGenerateShortId(setIsGeneratingShortId: (value: boolean) => void, setGeneratedShortId: (value: string) => void, showResultDialog: ShowCoreResult, t: TFunction) {
  return async () => {
    try {
      setIsGeneratingShortId(true)
      const randomBytes = new Uint8Array(8)
      crypto.getRandomValues(randomBytes)
      const shortId = Array.from(randomBytes)
        .map(byte => byte.toString(16).padStart(2, '0'))
        .join('')
      setGeneratedShortId(shortId)
      showResultDialog('shortId', { shortId })
      toast.success(t('coreConfigModal.shortIdGenerated'))
    } catch (error) {
      toast.error(t('coreConfigModal.shortIdGenerationFailed'))
    } finally {
      setIsGeneratingShortId(false)
    }
  }
}

function useRealityShortId(showResultDialog: ShowCoreResult) {
  const { t } = useTranslation()
  const [isGeneratingShortId, setIsGeneratingShortId] = useState(false)
  const [generatedShortId, setGeneratedShortId] = useState<string | null>(null)
  const generateShortId = createGenerateShortId(setIsGeneratingShortId, setGeneratedShortId, showResultDialog, t)
  const viewShortId = () => {
    if (generatedShortId) {
      showResultDialog('shortId', { shortId: generatedShortId })
    } else {
      generateShortId()
    }
  }
  return { isGeneratingShortId, generatedShortId, viewShortId, generateShortId }
}

function createGenerateShadowsocksPassword(setIsGeneratingShadowsocksPassword: (value: boolean) => void, setGeneratedShadowsocksPassword: (value: { password: string; encryptionMethod: string }) => void, showResultDialog: ShowCoreResult, t: TFunction) {
  return async (value: string) => {
    if (!canGenerateShadowsocksPassword(value)) {
      toast.error(t('coreConfigModal.shadowsocksPasswordGenerationFailed'))
      return
    }
    try {
      setIsGeneratingShadowsocksPassword(true)
      const result = kitGenerateShadowsocksPassword(value)
      if (!result) return

      setGeneratedShadowsocksPassword({ password: result.password, encryptionMethod: result.encryptionMethod })
      showResultDialog('shadowsocksPassword', { password: result.password, encryptionMethod: result.encryptionMethod })
      toast.success(t('coreConfigModal.shadowsocksPasswordGenerated'))
    } catch (error) {
      toast.error(t('coreConfigModal.shadowsocksPasswordGenerationFailed'))
    } finally {
      setIsGeneratingShadowsocksPassword(false)
    }
  }
}

function useShadowsocksTools(showResultDialog: ShowCoreResult) {
  const { t } = useTranslation()
  const [selectedEncryptionMethod, setSelectedEncryptionMethod] = useState<string>(SHADOWSOCKS_PASSWORD_GENERATION_METHODS[0])
  const [isGeneratingShadowsocksPassword, setIsGeneratingShadowsocksPassword] = useState(false)
  const [generatedShadowsocksPassword, setGeneratedShadowsocksPassword] = useState<{ password: string; encryptionMethod: string } | null>(null)
  const generateShadowsocksPassword = createGenerateShadowsocksPassword(setIsGeneratingShadowsocksPassword, setGeneratedShadowsocksPassword, showResultDialog, t)
  const viewShadowsocksPassword = () => {
    if (generatedShadowsocksPassword && canGenerateShadowsocksPassword(selectedEncryptionMethod)) {
      showResultDialog('shadowsocksPassword', generatedShadowsocksPassword)
    } else {
      generateShadowsocksPassword(selectedEncryptionMethod)
    }
  }
  return { selectedEncryptionMethod, setSelectedEncryptionMethod, isGeneratingShadowsocksPassword, generatedShadowsocksPassword, setGeneratedShadowsocksPassword, viewShadowsocksPassword, generateShadowsocksPassword }
}

function createHandleGenerateMldsa65(setIsGeneratingMldsa65: (value: boolean) => void, setGeneratedMldsa65: (value: { seed: string; verify: string }) => void, showResultDialog: ShowCoreResult, t: TFunction) {
  return async () => {
    try {
      setIsGeneratingMldsa65(true)
      const result = await generateMldsa65()
      setGeneratedMldsa65(result)
      showResultDialog('mldsa65', result)
      toast.success(t('coreConfigModal.mldsa65Generated'))
    } catch (error) {
      const message = error instanceof Error ? error.message : t('coreConfigModal.mldsa65GenerationFailed', { defaultValue: 'Failed to generate ML-DSA-65 keys' })
      toast.error(message)
    } finally {
      setIsGeneratingMldsa65(false)
    }
  }
}

function useMldsaTools(showResultDialog: ShowCoreResult) {
  const { t } = useTranslation()
  const [isGeneratingMldsa65, setIsGeneratingMldsa65] = useState(false)
  const [generatedMldsa65, setGeneratedMldsa65] = useState<{ seed: string; verify: string } | null>(null)
  const handleGenerateMldsa65 = createHandleGenerateMldsa65(setIsGeneratingMldsa65, setGeneratedMldsa65, showResultDialog, t)
  const viewMldsa65 = () => {
    if (generatedMldsa65) {
      showResultDialog('mldsa65', generatedMldsa65)
    } else {
      handleGenerateMldsa65()
    }
  }
  return { isGeneratingMldsa65, generatedMldsa65, viewMldsa65, handleGenerateMldsa65 }
}

function createWireGuardGenerator(setGeneratedWireGuardKeyPair: (pair: { publicKey: string; privateKey: string }) => void, showResultDialog: ShowCoreResult, t: TFunction) {
  return () => {
    try {
      const keyPair = generateWireGuardKeyPair()
      setGeneratedWireGuardKeyPair(keyPair)
      showResultDialog('wireguardKeyPair', keyPair)
      toast.success(t('coreConfigModal.wireguardKeyPairGenerated', { defaultValue: 'WireGuard keypair generated' }))
    } catch (error) {
      toast.error(t('coreConfigModal.wireguardKeyPairGenerationFailed', { defaultValue: 'Failed to generate WireGuard keypair' }))
    }
  }
}

function useWireGuardTools(showResultDialog: ShowCoreResult) {
  const { t } = useTranslation()
  const [generatedWireGuardKeyPair, setGeneratedWireGuardKeyPair] = useState<{ publicKey: string; privateKey: string } | null>(null)
  const generateWireGuardKeys = useMemo(() => createWireGuardGenerator(setGeneratedWireGuardKeyPair, showResultDialog, t), [showResultDialog, t])
  const viewWireGuardKeys = useCallback(() => {
    if (generatedWireGuardKeyPair) {
      showResultDialog('wireguardKeyPair', generatedWireGuardKeyPair)
      return
    }

    generateWireGuardKeys()
  }, [generateWireGuardKeys, generatedWireGuardKeyPair, showResultDialog])
  return { generatedWireGuardKeyPair, setGeneratedWireGuardKeyPair, viewWireGuardKeys, generateWireGuardKeys }
}

function useVlessTools(showResultDialog: ShowCoreResult) {
  const [selectedVlessVariant, setSelectedVlessVariant] = useState<VlessKeyVariant>('x25519')
  const [vlessAdvancedSeed, setVlessAdvancedSeed] = useState<VlessBuilderOptions | undefined>(undefined)
  const [isVlessAdvancedModalOpen, setIsVlessAdvancedModalOpen] = useState(false)
  const [generatedVLESS, setGeneratedVLESS] = useState<any>(null)
  const viewVLESS = () => {
    if (generatedVLESS) {
      showResultDialog('vlessEncryption', generatedVLESS)
    } else {
      setVlessAdvancedSeed(undefined)
      setIsVlessAdvancedModalOpen(true)
    }
  }
  return { selectedVlessVariant, setSelectedVlessVariant, vlessAdvancedSeed, setVlessAdvancedSeed, isVlessAdvancedModalOpen, setIsVlessAdvancedModalOpen, generatedVLESS, setGeneratedVLESS, viewVLESS }
}

export function useCoreKeyTools() {
  const result = useCoreResult()
  const show = result.showResultDialog
  return {
    ...result,
    ...useRealityKeyPair(show),
    ...useRealityShortId(show),
    ...useShadowsocksTools(show),
    ...useMldsaTools(show),
    ...useWireGuardTools(show),
    ...useVlessTools(show),
  }
}

export type CoreKeyTools = ReturnType<typeof useCoreKeyTools>
