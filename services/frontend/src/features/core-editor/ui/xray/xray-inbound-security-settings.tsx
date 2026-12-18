import { FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { LoaderButton } from '@/shared/ui/loader-button'
import { Separator } from '@/shared/ui/separator'
import { cn } from '@/shared/lib/utils'
import type { Inbound } from '@waylane/xray-config-kit'
import type { TFunction } from 'i18next'
import type { UseFormReturn } from 'react-hook-form'
import {
  getInboundSecurityFieldDefinition,
  securityFieldName,
  type InboundDialogFormValues,
  type InboundFormCapabilities,
} from '../../lib/xray-inbound-form-projection'
import { allowsInboundRealityKeyActions, showInboundGenericSecurityField } from '../../lib/xray-inbound-security-policy'
import { isBooleanParityField } from '../../lib/xray-parity-field'
import { inferParityFieldMode, parseOutboundSettingValue } from '../../lib/xray-parity-value'
import { transportParityFieldLabel, XrayParityFormControl } from '../shared/xray-parity-form-control'
import { RealityPresetModeSelector, type RealityKeyMode } from './reality-preset-mode-selector'
import { InboundTlsCertificateSettings, type TlsCertificateSettingsModel } from './xray-inbound-tls-certificates'
import { InboundTlsEchSettings, type InboundEchSettingsModel } from './xray-inbound-tls-ech'

export type InboundRealityActionsModel = {
  watchedRealityKeyMode: RealityKeyMode
  realityPresetId: string | undefined
  coreId: number | null
  detailOpen: boolean
  dialogMode: 'add' | 'edit'
  hasActualChanges: boolean
  finalizeDetailClose: () => void
  generateRealityKeys: () => Promise<void>
  generateShortId: () => Promise<void>
  handleGenerateMldsa65: () => Promise<void>
  isGeneratingRealityKeyPair: boolean
  isGeneratingRealityShortId: boolean
  isGeneratingMldsa65: boolean
  setIsRealityScanOpen: (open: boolean) => void
  setRealityScanTarget: (target: string) => void
}

export type InboundSecurityPanelModel = {
  inbound: Inbound | undefined
  form: Pick<UseFormReturn<InboundDialogFormValues>, 'control' | 'getValues' | 'setValue' | 'clearErrors'>
  t: TFunction
  caps: InboundFormCapabilities
  inboundSecurityType: string | undefined
  securityFieldOrder: readonly string[]
  displaySecurityFieldOrderMain: readonly string[]
  inboundTlsBooleanGridFieldOrder: readonly string[]
  patchSecurity: (patch: Record<string, unknown>) => void
  revalidateRealityInboundForm: () => void
  certificates: TlsCertificateSettingsModel
  ech: InboundEchSettingsModel
  reality: InboundRealityActionsModel
}

type MetadataFieldDefinition = Parameters<typeof parseOutboundSettingValue>[0]
type SecurityPanelProps = { model: InboundSecurityPanelModel }

const INBOUND_SECURITY_ACTION_GRID_ITEM_CLASS = 'flex w-full min-w-0 self-end'

/** Plain English only — Xray REALITY / TLS / ECH field hints (not i18n). */
const INBOUND_SECURITY_PARITY_PLACEHOLDER: Readonly<Record<string, string>> = {
  dest: 'host:port for REALITY handshake target (e.g. www.microsoft.com:443)',
  serverName: 'TLS SNI (e.g. www.example.com)',
  serverNames: 'One allowed SNI per line',
  privateKey: 'REALITY X25519 private key (base64)',
  publicKey: 'REALITY X25519 public key (base64)',
  shortId: '8 hex chars (optional shortId)',
  shortIds: 'One 8-hex shortId per line',
  fingerprint: 'uTLS fingerprint: chrome, firefox, safari, ios, …',
  spiderX: 'First HTTP request path (often /)',
  minClientVer: 'Minimum Xray-core version string (e.g. 25.9.11)',
  maxTimeDiff: 'Max client time skew in ms (0 = do not check)',
  xver: 'REALITY xver: 0 or 1',
  mldsa65Seed: 'ML-DSA-65 seed (PQ REALITY)',
  mldsa65Verify: 'ML-DSA-65 verify public key',
  pinnedPeerCertificateChainSha256: 'SHA256 fingerprints of peer cert chain (base64, one per line)',
  verifyPeerCertByName: 'Certificate SAN/CN names to verify (comma-separated)',
  verifyPeerCertInNames: 'Certificate SAN/CN names to verify (comma-separated)',
  echServerKeys: 'ECH server keys (PEM or base64 per Xray)',
  echConfigList: 'ECH ECHConfigList (base64)',
}

function inboundSecurityParityPlaceholder(jsonKey: string): string | undefined {
  return INBOUND_SECURITY_PARITY_PLACEHOLDER[jsonKey]
}

function InboundRealityPresetMode({ model }: SecurityPanelProps) {
  const { form, inbound, reality } = model
  const { coreId, detailOpen, dialogMode, finalizeDetailClose, hasActualChanges, realityPresetId, watchedRealityKeyMode } = reality
  if (!inbound || inbound.protocol === 'unmanaged' || inbound.protocol === 'wireguard' || !('transport' in inbound) || !('security' in inbound)) return null
  return (
    <RealityPresetModeSelector
      open={detailOpen}
      coreId={coreId}
      inboundSaved={dialogMode === 'edit'}
      inboundTag={inbound.tag}
      initialPresetId={realityPresetId}
      hasUnsavedChanges={hasActualChanges}
      mode={watchedRealityKeyMode}
      onModeChange={mode => {
        form.setValue('realityKeyMode', mode)
        form.clearErrors(['sec_privateKey', 'sec_mldsa65Seed', 'sec_mldsa65Verify'])
      }}
      onApplied={() => finalizeDetailClose()}
    />
  )
}

function InboundRealityActions({ model, jsonKey }: SecurityPanelProps & { jsonKey: string }) {
  const { form, reality, t } = model
  const {
    generateRealityKeys, generateShortId, handleGenerateMldsa65, isGeneratingMldsa65, isGeneratingRealityKeyPair,
    isGeneratingRealityShortId, realityPresetId, setIsRealityScanOpen, setRealityScanTarget, watchedRealityKeyMode,
  } = reality
  const allowsManualKeyActions = allowsInboundRealityKeyActions(watchedRealityKeyMode, realityPresetId)
  return (
    <>
      {allowsManualKeyActions && jsonKey === 'serverNames' && (
      <div className="sm:col-span-2">
        <LoaderButton
          type="button"
          onClick={() => void generateRealityKeys()}
          className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11"
          isLoading={isGeneratingRealityKeyPair}
          loadingText={t('coreConfigModal.generatingKeyPair')}
        >
          <span className="flex items-center gap-2 truncate">{t('coreConfigModal.generateKeyPair')}</span>
        </LoaderButton>
      </div>
    )}
    {allowsManualKeyActions && jsonKey === 'publicKey' && (
      <div className="sm:col-span-2">
        <LoaderButton
          type="button"
          onClick={() => void generateShortId()}
          className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11"
          isLoading={isGeneratingRealityShortId}
          loadingText={t('coreConfigModal.generatingShortId')}
        >
          <span className="flex items-center gap-2 truncate">{t('coreConfigModal.generateShortId')}</span>
        </LoaderButton>
      </div>
    )}
    {allowsManualKeyActions && jsonKey === 'fingerprint' && (
      <div className="w-full min-w-0 space-y-2 sm:col-span-2">
        <LoaderButton
          type="button"
          onClick={() => void handleGenerateMldsa65()}
          className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11"
          isLoading={isGeneratingMldsa65}
          loadingText={t('coreConfigModal.generatingMldsa65')}
        >
          <span className="flex items-center gap-2 truncate">{t('coreConfigModal.generateMldsa65')}</span>
        </LoaderButton>
        <p className="text-muted-foreground text-xs leading-relaxed">
          {t('coreConfigModal.mldsa65DestCertHint', {
            defaultValue:
              'Optional. Requires a matching seed+verify pair. The REALITY target should use a large (typically RSA) certificate — ECDSA targets often fail silently with no useful client/server logs.',
          })}
        </p>
      </div>
    )}
    {jsonKey === 'target' && (
      <div className={INBOUND_SECURITY_ACTION_GRID_ITEM_CLASS}>
        <LoaderButton
          type="button"
          variant="outline"
          onClick={() => {
            const destValue = form.getValues(securityFieldName('target'))
            setRealityScanTarget(typeof destValue === 'string' ? destValue : '')
            setIsRealityScanOpen(true)
          }}
          className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11"
          isLoading={false}
        >
          <span className="flex items-center gap-2 truncate">{t('coreConfigModal.scanRealityTarget', { defaultValue: 'Scan target' })}</span>
        </LoaderButton>
      </div>
    )}
    </>
  )
}

type SecurityMetadataFieldProps = SecurityPanelProps & { type: string; jsonKey: string }
type SecurityMetadataControlProps = SecurityMetadataFieldProps & {
  definition: MetadataFieldDefinition
  value: string
  onChange: (value: string) => void
}

function patchSecurityMetadata(model: InboundSecurityPanelModel, field: string, definition: MetadataFieldDefinition, value: string): void {
  try {
    model.patchSecurity({ [field]: parseOutboundSettingValue(definition, value) })
  } catch {
    /* invalid JSON fragment — wait for valid input */
  }
  model.revalidateRealityInboundForm()
}

function InboundSecurityMetadataControl({ model, type, jsonKey, definition, value, onChange }: SecurityMetadataControlProps) {
  const isBoolean = isBooleanParityField(definition)
  const wide = inferParityFieldMode(definition) !== 'scalar' || isBoolean ||
    ['xver', 'serverName', 'serverNames'].includes(jsonKey) || (type === 'reality' && jsonKey === 'fingerprint')
  return (
    <FormItem className={cn('w-full min-w-0', wide && 'sm:col-span-2')}>
      {!isBoolean && <FormLabel className="text-xs font-medium">{transportParityFieldLabel(definition, model.t)}</FormLabel>}
      <XrayParityFormControl
        field={definition} value={value ?? ''} placeholder={inboundSecurityParityPlaceholder(jsonKey)}
        renderBooleanAsToggleRow={isBoolean} disabled={type === 'reality' && jsonKey === 'publicKey'}
        onChange={next => {
          onChange(next)
          patchSecurityMetadata(model, jsonKey, definition, next)
        }}
      />
      <FormMessage />
    </FormItem>
  )
}

function InboundSecurityMetadataField(props: SecurityMetadataFieldProps) {
  const { model, type, jsonKey } = props
  const { realityPresetId, watchedRealityKeyMode } = model.reality
  if (!showInboundGenericSecurityField(type, jsonKey, model.inbound?.protocol, watchedRealityKeyMode, realityPresetId)) return null
  const definition = getInboundSecurityFieldDefinition(model.caps, type, jsonKey)
  if (!definition) return null
  return (
    <>
      {jsonKey !== 'echSockopt' && (
        <FormField control={model.form.control} name={securityFieldName(jsonKey)} render={({ field }) => (
          <InboundSecurityMetadataControl {...props} definition={definition} value={field.value} onChange={field.onChange} />
        )} />
      )}
      {type === 'tls' && jsonKey === 'echSockopt' && <InboundTlsEchSettings model={model.ech} />}
      {type === 'reality' && <InboundRealityActions model={model} jsonKey={jsonKey} />}
    </>
  )
}

export function InboundStreamSecuritySettings({ model }: SecurityPanelProps) {
  const { displaySecurityFieldOrderMain, inbound, inboundSecurityType, securityFieldOrder, t } = model
  if (!inbound || !inboundSecurityType || securityFieldOrder.length === 0) return null
  return (
    <>
      <Separator className="my-2 sm:col-span-2" />
      <div className="sm:col-span-2">
        <h4 className="text-muted-foreground mb-3 text-xs font-semibold tracking-wide uppercase">
          {t('coreEditor.inbound.securityAdvanced.title', { defaultValue: 'Security settings' })}
        </h4>
        <div className="grid gap-3 sm:grid-cols-2">
          {inboundSecurityType === 'tls' && <InboundTlsCertificateSettings model={model.certificates} />}
          {inboundSecurityType === 'reality' && <InboundRealityPresetMode model={model} />}
          {displaySecurityFieldOrderMain.map(jsonKey => (
            <InboundSecurityMetadataField key={jsonKey} model={model} type={inboundSecurityType} jsonKey={jsonKey} />
          ))}
        </div>
      </div>
    </>
  )
}

type InboundTlsFlagControlProps = SecurityPanelProps & {
  definition: MetadataFieldDefinition
  jsonKey: string
  value: string
  onChange: (value: string) => void
}

function InboundTlsFlagControl({ model, definition, jsonKey, value, onChange }: InboundTlsFlagControlProps) {
  return (
    <FormItem className="w-full min-w-0">
      <XrayParityFormControl field={definition} value={value ?? ''} renderBooleanAsToggleRow onChange={next => {
        onChange(next)
        try {
          model.patchSecurity({ [jsonKey]: parseOutboundSettingValue(definition, next) })
        } catch {
          /* invalid JSON fragment — wait for valid input */
        }
      }} />
      <FormMessage />
    </FormItem>
  )
}

function InboundTlsFlagField({ model, jsonKey }: SecurityPanelProps & { jsonKey: string }) {
  const definition = model.caps.securityFieldDefinitions.tls?.[jsonKey]
  if (!definition) return null
  return <FormField control={model.form.control} name={securityFieldName(jsonKey)} render={({ field }) => (
    <InboundTlsFlagControl model={model} jsonKey={jsonKey} definition={definition} value={field.value} onChange={field.onChange} />
  )} />
}

export function InboundTlsFlags({ model }: SecurityPanelProps) {
  const { inboundSecurityType, inboundTlsBooleanGridFieldOrder } = model
  if (inboundSecurityType !== 'tls' || inboundTlsBooleanGridFieldOrder.length === 0) return null
  return (
    <div className="sm:col-span-2">
      <div className="grid gap-3 sm:grid-cols-2">
        {inboundTlsBooleanGridFieldOrder.map(jsonKey => <InboundTlsFlagField key={jsonKey} model={model} jsonKey={jsonKey} />)}
      </div>
    </div>
  )
}
