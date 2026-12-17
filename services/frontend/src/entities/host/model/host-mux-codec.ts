import type { BaseHost, MultiplexProtocol, Xudp } from '@/shared/api/generated'
import type { HostFormValues } from './host-form'

type HostMux = NonNullable<BaseHost['mux_settings']>
type FormMux = NonNullable<HostFormValues['mux_settings']>

function xrayFromHost(settings: HostMux['xray']) {
  if (!settings) return undefined
  return {
    enabled: settings.enabled ?? false,
    concurrency: settings.concurrency ?? null,
    xudp_concurrency: settings.xudpConcurrency ?? null,
    xudp_proxy_443: settings.xudpProxyUDP443 ?? 'reject',
  }
}

function muxFlag<T extends null | undefined>(value: boolean | null | undefined, empty: T): boolean | T {
  return value == null ? empty : value
}

function proxyMuxFromHost<T extends null | undefined>(settings: NonNullable<HostMux['sing_box']>, empty: T) {
  return {
    enable: settings.enable ?? false,
    protocol: settings.protocol ?? 'smux',
    max_connections: settings.max_connections ?? null,
    max_streams: settings.max_streams ?? null,
    min_streams: settings.min_streams ?? null,
    padding: muxFlag<T>(settings.padding, empty),
    brutal: settings.brutal ?? null,
  }
}

function clashFromHost<T extends null | undefined>(settings: HostMux['clash'], empty: T) {
  if (!settings) return undefined
  return {
    ...proxyMuxFromHost<T>(settings, empty),
    statistic: muxFlag<T>(settings.statistic, empty),
    only_tcp: muxFlag<T>(settings.only_tcp, empty),
  }
}

export function muxFromHost<T extends null | undefined>(settings: BaseHost['mux_settings'], empty: T) {
  if (!settings) return undefined
  return {
    xray: xrayFromHost(settings.xray),
    sing_box: settings.sing_box ? proxyMuxFromHost<T>(settings.sing_box, empty) : undefined,
    clash: clashFromHost<T>(settings.clash, empty),
  }
}

function proxyMuxToApi(settings: NonNullable<FormMux['sing_box']>) {
  return {
    enable: settings.enable || false,
    protocol: settings.protocol === 'none' ? undefined : (settings.protocol as MultiplexProtocol),
    max_connections: settings.max_connections || undefined,
    max_streams: settings.max_streams || undefined,
    min_streams: settings.min_streams || undefined,
    padding: settings.padding || undefined,
    brutal: settings.brutal || undefined,
  }
}

function clashToApi(settings: FormMux['clash']) {
  if (!settings) return undefined
  return {
    ...proxyMuxToApi(settings),
    statistic: settings.statistic || undefined,
    only_tcp: settings.only_tcp || undefined,
  }
}

function xrayToApi(settings: FormMux['xray']) {
  if (!settings) return undefined
  return {
    enabled: settings.enabled || false,
    concurrency: settings.concurrency || undefined,
    xudp_concurrency: settings.xudp_concurrency || undefined,
    xudp_proxy_udp_443: settings.xudp_proxy_443 === 'none' ? undefined : (settings.xudp_proxy_443 as Xudp),
  }
}

function muxProtocolEnabled(protocol: string | null | undefined) {
  return Boolean(protocol && protocol !== 'none')
}

export function muxToApi(settings: HostFormValues['mux_settings']) {
  if (!settings) return undefined
  if (!muxProtocolEnabled(settings.sing_box?.protocol) &&
      !muxProtocolEnabled(settings.clash?.protocol) && !settings.xray?.concurrency) return undefined
  return {
    ...settings,
    sing_box: settings.sing_box ? proxyMuxToApi(settings.sing_box) : undefined,
    clash: clashToApi(settings.clash),
    xray: xrayToApi(settings.xray),
  }
}
