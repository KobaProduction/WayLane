import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  generateMldsa65Keys, generateRealityKeyPair, generateRealityShortId, generateShadowsocksPassword, generateWireGuardKeyPair,
  SHADOWSOCKS_PASSWORD_GENERATION_METHODS, type VlessEncryptionResult,
} from '@/entities/core-config'

export type KeyTool = 'reality' | 'shortId' | 'wireGuard' | 'mldsa65' | 'vless' | typeof SHADOWSOCKS_PASSWORD_GENERATION_METHODS[number]
type VlessResult = { result: VlessEncryptionResult; variant: 'x25519' | 'mlkem768' }
type KeyFields = Partial<Record<'privateKey' | 'publicKey' | 'shortId' | 'mldsa65Seed' | 'mldsa65Verify' |
  'shadowsocksPassword' | 'encryption' | 'decryption', string>>

async function generateFields(tool: Exclude<KeyTool, 'vless'>): Promise<KeyFields> {
  switch (tool) {
    case 'reality': return generateRealityKeyPair()
    case 'wireGuard': return generateWireGuardKeyPair()
    case 'shortId': return { shortId: generateRealityShortId() }
    case 'mldsa65': {
      const { seed, verify } = await generateMldsa65Keys()
      return { mldsa65Seed: seed, mldsa65Verify: verify }
    }
    default: {
      const generated = generateShadowsocksPassword(tool)
      if (!generated) throw new Error('Unsupported method')
      return { shadowsocksPassword: generated.password }
    }
  }
}

function useKeyGeneration(show: (tool: KeyTool, fields: KeyFields) => void) {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  async function generate(tool: Exclude<KeyTool, 'vless'>) {
    setPending(true)
    try {
      show(tool, await generateFields(tool))
    } catch {
      toast.error(t('coreConfigModal.genericError'))
    } finally {
      setPending(false)
    }
  }
  return { pending, generate }
}

function useVlessGeneration(show: (tool: KeyTool, fields: KeyFields) => void) {
  const { t } = useTranslation()
  const [vless, setVless] = useState<VlessResult>()
  const [editing, setEditing] = useState(false)
  function acceptVless(payload: VlessResult) {
    const pair = payload.result[payload.variant]
    if (!pair) return toast.error(t('coreConfigModal.genericError'))
    setVless(payload)
    show('vless', { decryption: pair.decryption, encryption: pair.encryption })
  }
  return { vless, editing, setEditing, acceptVless }
}

export function useCoreKeyTools() {
  const [results, setResults] = useState<Partial<Record<KeyTool, KeyFields>>>({})
  const [current, setCurrent] = useState<KeyTool>()
  function show(tool: KeyTool, fields: KeyFields) {
    setResults(previous => ({ ...previous, [tool]: fields }))
    setCurrent(tool)
  }
  const { pending, generate } = useKeyGeneration(show)
  const builder = useVlessGeneration(show)
  function open(tool: KeyTool, regenerate = false) {
    if (pending) return
    if (!regenerate && results[tool]) return setCurrent(tool)
    if (tool !== 'vless') return void generate(tool)
    setCurrent(undefined)
    builder.setEditing(true)
  }
  return { current, fields: current && results[current], open, pending, close: () => setCurrent(undefined), ...builder }
}
