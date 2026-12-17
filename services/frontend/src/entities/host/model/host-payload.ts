import type { BaseHost, CreateHost, ProxyHostALPN, ProxyHostFingerprint } from '@/shared/api/generated'
import { mapHostFragmentSettingsForForm, mapHostTransportSettingsForApi, type HostFormValues } from './host-form'
import { muxFromHost, muxToApi } from './host-mux-codec'
import { transportForForm, transportForOrder } from './host-transport-codec'

function editableList<T>(value: T | T[] | null | undefined): T[] {
  if (Array.isArray(value)) return value
  return value ? [value] : []
}

function editableDestination(host: BaseHost) {
  return {
    remark: host.remark || '',
    address: editableList(host.address),
    port: host.port ? Number(host.port) : undefined,
    inbound_tag: host.inbound_tag || '',
    status: host.status || [],
    host: editableList(host.host),
    sni: editableList(host.sni),
    path: host.path || '',
    http_headers: host.http_headers || {},
  }
}

function editableSecurity(host: BaseHost) {
  return {
    security: host.security || 'inbound_default',
    alpn: editableList(host.alpn),
    fingerprint: host.fingerprint || '',
    allowinsecure: host.allowinsecure || false,
    random_user_agent: host.random_user_agent || false,
    use_sni_as_host: host.use_sni_as_host || false,
    vless_route: host.vless_route || '',
    priority: host.priority || 0,
    is_disabled: host.is_disabled || false,
  }
}

function editableTlsFields(host: BaseHost) {
  return {
    ech_config_list: host.ech?.xray?.config_list || undefined,
    ech_query_strategy: host.ech?.xray?.query_strategy || undefined,
    mihomo_ech_config: host.ech?.mihomo?.config || undefined,
    mihomo_ech_query_server_name: host.ech?.mihomo?.query_server_name || undefined,
    sing_box_ech_config: host.ech?.sing_box?.config || undefined,
    sing_box_ech_query_server_name: host.ech?.sing_box?.query_server_name || undefined,
    pinned_peer_cert_sha256: host.pinned_peer_cert_sha256 || undefined,
    verify_peer_cert_by_name: host.verify_peer_cert_by_name || [],
  }
}

function editableWireGuard(settings: BaseHost['wireguard_overrides']) {
  if (!settings) return undefined
  return {
    allowed_ips: settings.allowed_ips ?? [],
    mtu: settings.mtu ?? undefined,
    reserved: settings.reserved ?? '',
    keepalive_seconds: settings.keepalive_seconds ?? undefined,
    dns: settings.dns ?? [],
  }
}

function editableTemplates(settings: BaseHost['subscription_templates']) {
  if (!settings) return undefined
  return {
    xray: settings.xray ?? undefined,
  }
}

function editableNoise(settings: BaseHost['noise_settings']) {
  if (!settings) return undefined
  return {
    xray:
      settings.xray?.map(noise => ({
        type: noise.type,
        packet: noise.packet ?? '',
        delay: noise.delay ?? '',
        apply_to: (noise.apply_to as 'ip' | 'ipv4' | 'ipv6') || 'ip',
      })) ?? undefined,
  }
}

export function hostToForm(host: BaseHost): HostFormValues {
  return {
    ...editableDestination(host),
    ...editableSecurity(host),
    ...editableTlsFields(host),
    subscription_templates: editableTemplates(host.subscription_templates),
    final_mask_settings: host.final_mask_settings ?? undefined,
    cipher_suites: host.cipher_suites ?? undefined,
    fragment_settings: mapHostFragmentSettingsForForm(host.fragment_settings),
    noise_settings: editableNoise(host.noise_settings),
    mux_settings: muxFromHost<null>(host.mux_settings, null),
    transport_settings: transportForForm(host.transport_settings),
    wireguard_overrides: editableWireGuard(host.wireguard_overrides),
  }
}

function nextPriority(hosts: readonly BaseHost[] | undefined) {
  return hosts?.length ? Math.max(...hosts.map(host => host.priority ?? 0)) + 1 : 0
}

function xrayEch(configList: HostFormValues['ech_config_list'], strategy: HostFormValues['ech_query_strategy']) {
  if (!configList && !strategy) return undefined
  return { config_list: configList || undefined, query_strategy: strategy || undefined }
}

function clientEch(config: HostFormValues['mihomo_ech_config'], serverName: HostFormValues['mihomo_ech_query_server_name']) {
  if (!config && !serverName) return undefined
  return { config: config || undefined, query_server_name: serverName || undefined }
}

function echForApi(form: HostFormValues): CreateHost['ech'] {
  const xray = xrayEch(form.ech_config_list, form.ech_query_strategy)
  const mihomo = clientEch(form.mihomo_ech_config, form.mihomo_ech_query_server_name)
  const sing_box = clientEch(form.sing_box_ech_config, form.sing_box_ech_query_server_name)
  return xray || mihomo || sing_box ? { xray, mihomo, sing_box } : undefined
}

function xrayFragments(settings: NonNullable<HostFormValues['fragment_settings']>['xray']) {
  if (!settings) return undefined
  return {
    packets: settings.packets || '',
    length: settings.length || '',
    interval: settings.interval || '',
  }
}

function singBoxFragments(settings: NonNullable<HostFormValues['fragment_settings']>['sing_box']) {
  if (!settings?.fragment) return undefined
  return {
    fragment: settings.fragment,
    fragment_fallback_delay: settings.fragment_fallback_delay || undefined,
    record_fragment: settings.record_fragment || undefined,
  }
}

function fragmentsForApi(settings: HostFormValues['fragment_settings']) {
  const xray = xrayFragments(settings?.xray)
  const sing_box = singBoxFragments(settings?.sing_box)
  return xray || sing_box ? { xray, sing_box } : undefined
}

function noiseForApi(settings: HostFormValues['noise_settings']) {
  if (!settings?.xray) return undefined
  return {
    xray: settings.xray.map(noise => ({
      type: noise.type,
      packet: noise.packet,
      delay: noise.delay,
      apply_to: noise.apply_to,
    })),
  }
}

function draftBody(form: HostFormValues) {
  const {
    ech_config_list: _xrayList,
    ech_query_strategy: _xrayStrategy,
    mihomo_ech_config: _mihomoConfig,
    mihomo_ech_query_server_name: _mihomoName,
    sing_box_ech_config: _singBoxConfig,
    sing_box_ech_query_server_name: _singBoxName,
    ...rest
  } = form
  return rest
}

export function hostToPayload(formData: HostFormValues, data: readonly BaseHost[] | undefined, editing: boolean): CreateHost {
  return {
    ...draftBody(formData),
    priority: editing ? formData.priority : nextPriority(data),
    alpn: formData.alpn as ProxyHostALPN[] | undefined,
    fingerprint: formData.fingerprint as ProxyHostFingerprint | undefined,
    ech: echForApi(formData),
    pinned_peer_cert_sha256: formData.pinned_peer_cert_sha256 || undefined,
    verify_peer_cert_by_name: formData.verify_peer_cert_by_name && formData.verify_peer_cert_by_name.length > 0 ? formData.verify_peer_cert_by_name : undefined,
    vless_route: formData.vless_route || undefined,
    transport_settings: mapHostTransportSettingsForApi(formData.transport_settings),
    mux_settings: muxToApi(formData.mux_settings),
    fragment_settings: fragmentsForApi(formData.fragment_settings),
    noise_settings: noiseForApi(formData.noise_settings),
  }
}

function orderingDestination(host: BaseHost) {
  return {
    id: host.id,
    remark: host.remark || '',
    address: host.address || [],
    port: host.port,
    inbound_tag: host.inbound_tag || '',
    status: host.status || [],
    host: host.host || [],
    sni: host.sni || [],
    path: host.path || '',
  }
}

function orderingSecurity(host: BaseHost) {
  return {
    security: host.security || 'inbound_default',
    alpn: host.alpn || [],
    fingerprint: host.fingerprint || '',
    allowinsecure: host.allowinsecure || false,
    is_disabled: host.is_disabled || false,
    random_user_agent: host.random_user_agent || false,
    use_sni_as_host: host.use_sni_as_host || false,
    vless_route: host.vless_route || undefined,
  } satisfies Partial<CreateHost>
}

function orderedHost(host: BaseHost, index: number): CreateHost {
  return {
    ...orderingDestination(host),
    ...orderingSecurity(host),
    priority: index, // New priority based on position
    ech: host.ech,
    pinned_peer_cert_sha256: host.pinned_peer_cert_sha256 || undefined,
    verify_peer_cert_by_name: host.verify_peer_cert_by_name || undefined,
    subscription_templates: host.subscription_templates ?? undefined,
    fragment_settings: host.fragment_settings,
    noise_settings: host.noise_settings,
    mux_settings: muxFromHost<undefined>(host.mux_settings, undefined),
    transport_settings: transportForOrder(host.transport_settings),
    wireguard_overrides: host.wireguard_overrides ?? undefined,
    http_headers: host.http_headers || {},
    final_mask_settings: host.final_mask_settings ?? undefined,
    cipher_suites: host.cipher_suites ?? undefined,
  }
}

export function hostsInOrder(updatedHosts: readonly BaseHost[]): CreateHost[] {
  return updatedHosts.map(orderedHost)
}
