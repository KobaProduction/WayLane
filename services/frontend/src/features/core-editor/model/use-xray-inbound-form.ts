import { zodResolver } from '@hookform/resolvers/zod'
import type { Inbound, Profile } from '@waylane/xray-config-kit'
import type { TFunction } from 'i18next'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useForm, type KeepStateOptions, type Resolver, type SetValueConfig, type UseFormReturn } from 'react-hook-form'
import { createInboundDialogSchema, realityInboundZodTriggerFieldNames, WIREGUARD_INBOUND_FORM_FIELDS } from '../lib/inbound-dialog-schema'
import {
  buildInboundFormSnapshot,
  CORE_EDITOR_SHADOWSOCKS_ENCRYPTION_METHODS,
  inboundSecurityReseedValues,
  inboundTransportReseedValues,
  inboundTunFormValues,
  inboundTunnelFormValues,
  inboundWireguardFormValues,
  type InboundDialogFormValues,
  type InboundFormCapabilities,
} from '../lib/xray-inbound-form-projection'

export type InboundForm = UseFormReturn<InboundDialogFormValues>

const INBOUND_ADDRESS_FORM_DEFAULTS = {
  protocol: 'vless',
  tag: '',
  listen: '',
  port: '',
}

const INBOUND_PROTOCOL_FORM_DEFAULTS = {
  vlessEncryptionMethod: 'none',
  encryption: 'none',
  decryption: '',
  vlessFlow: '',
  shadowsocksMethod: CORE_EDITOR_SHADOWSOCKS_ENCRYPTION_METHODS[0].value,
  shadowsocksPassword: '',
  shadowsocksNetwork: 'tcp,udp',
}

const INBOUND_LOCAL_LINK_FORM_DEFAULTS = {
  tunnelRewriteAddress: '',
  tunnelRewritePort: '',
  tunnelAllowedNetwork: 'tcp,udp',
  tunnelFollowRedirect: 'true',
  tunName: '',
  tunMtu: '',
  wgSecretKey: '',
  wgMtu: '',
  wgReserved: '',
}

const INBOUND_ADVANCED_FORM_DEFAULTS = {
  transport: 'tcp',
  security: 'none',
  realityKeyMode: 'manual',
  hysteriaObfsEnabled: 'false',
  hysteriaObfsPassword: '',
  hysteriaObfsPacketSize: '',
}

type UseInboundFormInstanceInput = { caps: InboundFormCapabilities; t: TFunction }

export function useInboundFormInstance(input: UseInboundFormInstanceInput) {
  const { caps, t } = input
  const inboundDialogSchema = useMemo(() => createInboundDialogSchema(caps, t), [caps, t])
  const form = useForm<InboundDialogFormValues>({
    resolver: zodResolver(inboundDialogSchema) as unknown as Resolver<InboundDialogFormValues>,
    defaultValues: {
      ...INBOUND_ADDRESS_FORM_DEFAULTS,
      ...INBOUND_PROTOCOL_FORM_DEFAULTS,
      ...INBOUND_LOCAL_LINK_FORM_DEFAULTS,
      ...INBOUND_ADVANCED_FORM_DEFAULTS,
    },
    // `onSubmit`: REALITY rules use `superRefine` on the whole form — with `onTouched`, focusing
    // e.g. Security runs the resolver once and surfaces every REALITY field error at once. With
    // `onSubmit`, errors appear when saving; then `reValidateMode: 'onChange'` clears them as values are fixed.
    mode: 'onSubmit',
    reValidateMode: 'onChange',
  })
  return { form }
}

type UseRealityFormRevalidationInput = { form: InboundForm }

export function useRealityFormRevalidation(input: UseRealityFormRevalidationInput) {
  const { form } = input
  /** `reValidateMode: 'onChange'` only runs after `isSubmitted`; we use `trigger()` on save, not `handleSubmit`, so re-run REALITY checks when those fields change. */
  const revalidateRealityInboundForm = useCallback(() => {
    if (form.getValues('security') !== 'reality') return
    void form.trigger(realityInboundZodTriggerFieldNames())
  }, [form])
  return { revalidateRealityInboundForm }
}

type DialogMode = 'add' | 'edit'
type RefCell<T> = { current: T }
type GetDraftValues = { getValues: (name: string) => string | undefined }
type ReseedForm = GetDraftValues & {
  setValue: (name: string, value: string, options: SetValueConfig) => void
}

type SnapshotForm = GetDraftValues & {
  getFieldState: (name: string) => { error?: unknown }
  reset: (values: Partial<InboundDialogFormValues>, options: KeepStateOptions) => void
  trigger: (names: readonly string[]) => Promise<boolean>
}

type FormFocus = {
  caps: InboundFormCapabilities
  detailOpen: boolean
  dialogMode: DialogMode
  draftInbound: Inbound | null
  realityPresetId: string | undefined
  selected: number
}

type HydrateFocusedInboundInput = FormFocus & {
  form: SnapshotForm
  formRowKeyRef: RefCell<string | null>
  profileRef: RefCell<Profile | null>
}

export function hydrateFocusedXrayInboundForm(input: HydrateFocusedInboundInput): void {
  const { caps, detailOpen, dialogMode, draftInbound, form, formRowKeyRef, profileRef, realityPresetId, selected } = input
  if (!detailOpen) {
    formRowKeyRef.current = null
    return
  }
  const profile = profileRef.current
  const row = draftInbound ?? profile?.inbounds[selected]
  if (!profile || !row || row.protocol === 'unmanaged') return
  const rowKey = `${dialogMode}:${selected}`
  const sameRow = formRowKeyRef.current === rowKey
  formRowKeyRef.current = rowKey
  const wgErrors = sameRow ? WIREGUARD_INBOUND_FORM_FIELDS.filter(name => form.getFieldState(name).error) : []
  const context = { mode: dialogMode, readDraftValue: (key: string) => form.getValues(key), caps }
  const next = buildInboundFormSnapshot(row, context, sameRow, realityPresetId ? 'preset' : 'manual')
  form.reset(next, { keepErrors: false, keepTouched: false, keepDirty: false })
  if (wgErrors.length > 0) void form.trigger(wgErrors)
}

export function useXrayInboundFormHydration(input: FormFocus & { form: InboundForm; profile: Profile | null }) {
  const { caps, detailOpen, selected, dialogMode, draftInbound, profile } = input
  const profileRef = useRef(profile)
  profileRef.current = profile
  /** A change to this open row reseeds from the latest draft, but keeps its invalid WireGuard input. */
  const formRowKeyRef = useRef<string | null>(null)
  // Reset only when the active row changes, not when the form or profile object rerenders.
  useEffect(() => hydrateFocusedXrayInboundForm({ ...input, formRowKeyRef, profileRef }), [caps, detailOpen, selected, dialogMode, draftInbound])
  return { profileRef }
}

const RESEED_OPTIONS = { shouldValidate: false, shouldDirty: false } as const

export function reseedXrayInboundSecurity(form: ReseedForm, row: Inbound, caps: InboundFormCapabilities): void {
  for (const { name, value } of inboundSecurityReseedValues(row, caps)) form.setValue(name, value, RESEED_OPTIONS)
}

export function reseedXrayInboundTransport(form: ReseedForm, row: Inbound, caps: InboundFormCapabilities, mode: DialogMode): void {
  const context = { mode, caps, readDraftValue: (key: string) => form.getValues(key) }
  for (const { name, value, preserveDraft } of inboundTransportReseedValues(row, context)) {
    if (!preserveDraft) form.setValue(name, value, RESEED_OPTIONS)
  }
}

function applyReseededValues(form: ReseedForm, fields: Record<string, string>): void {
  for (const [name, value] of Object.entries(fields)) form.setValue(name, value, RESEED_OPTIONS)
}

function applyWireguardReseed(form: ReseedForm, row: Inbound): void {
  const draft = row.protocol === 'wireguard'
    ? { mtu: form.getValues('wgMtu') ?? '', reserved: form.getValues('wgReserved') ?? '' }
    : undefined
  applyReseededValues(form, inboundWireguardFormValues(row, draft))
}

export function useXrayInboundFormReseeding({ form, caps, dialogMode }: { form: InboundForm; caps: InboundFormCapabilities; dialogMode: DialogMode }) {
  const syncTunnelFormFieldsFromInbound = useCallback((row: Inbound) => applyReseededValues(form, inboundTunnelFormValues(row)), [form])
  const syncTunFormFieldsFromInbound = useCallback((row: Inbound) => applyReseededValues(form, inboundTunFormValues(row)), [form])
  const syncWireguardFormFieldsFromInbound = useCallback((row: Inbound) => applyWireguardReseed(form, row), [form])
  return {
    syncSecurityFormFields: (row: Inbound) => reseedXrayInboundSecurity(form, row, caps),
    syncTransportFormFields: (row: Inbound) => reseedXrayInboundTransport(form, row, caps, dialogMode),
    syncTunnelFormFieldsFromInbound, syncTunFormFieldsFromInbound, syncWireguardFormFieldsFromInbound,
  }
}
