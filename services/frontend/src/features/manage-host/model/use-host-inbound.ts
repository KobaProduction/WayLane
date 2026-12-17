import { hostFormDefaultValues, type HostFormValues } from '@/entities/host'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { HostEditorForm, HostModalProps } from './host-modal-model'

const createHostFormDefaults = (): HostFormValues => ({
  ...hostFormDefaultValues,
  address: [],
  port: undefined,
  status: [],
  host: [],
  sni: [],
  http_headers: {},
  alpn: [],
  verify_peer_cert_by_name: [],
})

export function useDefaultHostForm(form: HostEditorForm, isDialogOpen: boolean, editingHost: boolean | undefined) {
  const resetFormToDefaults = useCallback(() => {
    form.reset(createHostFormDefaults())
    form.setValue('port', undefined, { shouldDirty: false, shouldTouch: false, shouldValidate: false })
    form.clearErrors('port')
  }, [form])
  useEffect(() => {
    if (isDialogOpen && !editingHost) {
      resetFormToDefaults()
    }
  }, [editingHost, isDialogOpen, resetFormToDefaults])
  return resetFormToDefaults
}

function clearNetworkSettings(form: HostEditorForm) {
  form.setValue('host', [], { shouldDirty: true })
  form.setValue('sni', [], { shouldDirty: true })
  form.setValue('path', '', { shouldDirty: true })
  form.setValue('http_headers', {}, { shouldDirty: true })
  form.setValue('security', 'inbound_default', { shouldDirty: true })
  form.setValue('alpn', [], { shouldDirty: true })
  form.setValue('fingerprint', '', { shouldDirty: true })
  form.setValue('cipher_suites', undefined, { shouldDirty: true })
  form.setValue('allowinsecure', false, { shouldDirty: true })
  form.setValue('random_user_agent', false, { shouldDirty: true })
  form.setValue('use_sni_as_host', false, { shouldDirty: true })
  form.setValue('vless_route', '', { shouldDirty: true })
}

function clearProxyTlsSettings(form: HostEditorForm) {
  form.setValue('ech_config_list', undefined, { shouldDirty: true })
  form.setValue('ech_query_strategy', undefined, { shouldDirty: true })
  form.setValue('mihomo_ech_config', undefined, { shouldDirty: true })
  form.setValue('mihomo_ech_query_server_name', undefined, { shouldDirty: true })
  form.setValue('sing_box_ech_config', undefined, { shouldDirty: true })
  form.setValue('sing_box_ech_query_server_name', undefined, { shouldDirty: true })
  form.setValue('pinned_peer_cert_sha256', undefined, { shouldDirty: true })
  form.setValue('verify_peer_cert_by_name', [], { shouldDirty: true })
  form.setValue('fragment_settings', undefined, { shouldDirty: true })
  form.setValue('noise_settings', undefined, { shouldDirty: true })
  form.setValue('mux_settings', undefined, { shouldDirty: true })
  form.setValue('transport_settings', undefined, { shouldDirty: true })
}

function wireGuardDefaults(form: HostEditorForm, isWireGuardInbound: boolean, editingHost: boolean | undefined) {
  if (!isWireGuardInbound) {
    form.setValue('wireguard_overrides', undefined, { shouldDirty: false })
    return
  }
  if (editingHost || form.getValues('wireguard_overrides') != null) return
  form.setValue('wireguard_overrides', { allowed_ips: [], reserved: '', mtu: undefined, keepalive_seconds: undefined, dns: [] }, { shouldDirty: false })
}

function useWireGuardDefaults(form: HostEditorForm, isWireGuardInbound: boolean, selectedInboundTag: string, editingHost: boolean | undefined) {
  useEffect(() => {
    if (!isWireGuardInbound || editingHost) return
    clearNetworkSettings(form)
    clearProxyTlsSettings(form)
  }, [form, isWireGuardInbound, selectedInboundTag, editingHost])
  useEffect(() => wireGuardDefaults(form, isWireGuardInbound, editingHost), [form, isWireGuardInbound, selectedInboundTag, editingHost])
}

function useHostInboundMode(isDialogOpen: boolean, selectedInboundTag: string, selectedInbound: NonNullable<HostModalProps['inboundDetails']>[number] | undefined, isLoadingInbounds: boolean) {
  const [resolvedHostMode, setResolvedHostMode] = useState<'xray' | 'wireguard'>('xray')
  useEffect(() => {
    if (!isDialogOpen) return
    if (selectedInboundTag && selectedInbound) {
      setResolvedHostMode(selectedInbound.protocol === 'wireguard' ? 'wireguard' : 'xray')
    } else if (!selectedInboundTag || !isLoadingInbounds) {
      setResolvedHostMode('xray')
    }
  }, [isDialogOpen, isLoadingInbounds, selectedInbound, selectedInboundTag])
  return { resolvedHostMode, setResolvedHostMode }
}

export function useHostInbound(form: HostEditorForm, isDialogOpen: boolean, editingHost: boolean | undefined, inboundDetails: HostModalProps['inboundDetails'], isLoadingInbounds: boolean) {
  const selectedInboundTag = form.watch('inbound_tag')
  const inbounds = useMemo(() => inboundDetails?.map(inbound => inbound.tag) || [], [inboundDetails])
  const selectedInbound = useMemo(() => inboundDetails?.find(inbound => inbound.tag === selectedInboundTag), [inboundDetails, selectedInboundTag])
  const isWireGuardInbound = selectedInbound?.protocol === 'wireguard'
  const isInboundModeResolved = !isDialogOpen || !selectedInboundTag || !!selectedInbound || !isLoadingInbounds
  const mode = useHostInboundMode(isDialogOpen, selectedInboundTag, selectedInbound, isLoadingInbounds)
  useWireGuardDefaults(form, isWireGuardInbound, selectedInboundTag, editingHost)
  return { inbounds, selectedInboundTag, isWireGuardInbound, isInboundModeResolved, ...mode }
}
