import type { HostFormValues } from '@/entities/host'
import { useState } from 'react'
import { cleanPayload } from './clean-payload'
import type { HostModalProps } from './host-modal-model'

type WireGuardDraft = NonNullable<HostFormValues['wireguard_overrides']>

function normalizeWireGuardOverrides(wg: WireGuardDraft | undefined): WireGuardDraft | undefined {
  if (!wg) return undefined
  const next: NonNullable<HostFormValues['wireguard_overrides']> = {}
  if (wg.allowed_ips?.length) next.allowed_ips = wg.allowed_ips
  if (wg.mtu != null && !Number.isNaN(Number(wg.mtu))) next.mtu = Number(wg.mtu)
  if (wg.reserved?.trim()) next.reserved = wg.reserved.trim()
  if (wg.keepalive_seconds != null && !Number.isNaN(Number(wg.keepalive_seconds))) {
    next.keepalive_seconds = Number(wg.keepalive_seconds)
  }
  if (wg.dns?.length) next.dns = wg.dns
  return Object.keys(next).length > 0 ? next : undefined
}

function stripProxyTransport(payload: HostFormValues) {
  payload.host = []
  payload.sni = []
  payload.path = ''
  payload.http_headers = {}
  payload.security = 'inbound_default'
  payload.alpn = []
  payload.fingerprint = ''
  payload.cipher_suites = undefined
  payload.allowinsecure = false
  payload.random_user_agent = false
  payload.use_sni_as_host = false
}

function stripProxyTls(payload: HostFormValues) {
  payload.vless_route = ''
  payload.ech_config_list = undefined
  payload.ech_query_strategy = undefined
  payload.mihomo_ech_config = undefined
  payload.mihomo_ech_query_server_name = undefined
  payload.sing_box_ech_config = undefined
  payload.sing_box_ech_query_server_name = undefined
  payload.pinned_peer_cert_sha256 = undefined
  payload.verify_peer_cert_by_name = []
  payload.mux_settings = undefined
  payload.transport_settings = undefined
}

function clearInboundIncompatibleFields(payload: HostFormValues, isWireGuardInbound: boolean) {
  if (!isWireGuardInbound) {
    payload.wireguard_overrides = undefined
    return
  }
  stripProxyTransport(payload)
  stripProxyTls(payload)
  payload.wireguard_overrides = normalizeWireGuardOverrides(payload.wireguard_overrides)
}

function normalizeSingBoxFragment(payload: HostFormValues) {
  const singBox = payload.fragment_settings?.sing_box
  if (!singBox) return
  if (!singBox.fragment) {
    singBox.fragment_fallback_delay = undefined
    singBox.record_fragment = undefined
  }
  const delay = singBox.fragment_fallback_delay
  if (delay && /^\d+$/.test(delay)) singBox.fragment_fallback_delay = delay + 'ms'
}

export function hostModalPayload(data: HostFormValues, isWireGuardInbound: boolean) {
  const payload = { ...data }
  clearInboundIncompatibleFields(payload, isWireGuardInbound)
  normalizeSingBoxFragment(payload)
  return cleanPayload(payload)
}

export function useHostModalSubmit(onSubmit: HostModalProps['onSubmit'], isWireGuardInbound: boolean, close: () => void) {
  const [, setSubmitting] = useState(false)
  return async (data: HostFormValues) => {
    setSubmitting(true)
    try {
      const response = await onSubmit(hostModalPayload(data, isWireGuardInbound))
      if (response.status >= 400) throw new Error('Operation failed with status: ' + response.status)
      close()
    } catch (error) {
      console.error(error)
    } finally { setSubmitting(false) }
  }
}
