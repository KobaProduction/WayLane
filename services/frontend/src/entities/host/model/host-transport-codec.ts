import type { BaseHost } from '@/shared/api/generated'
import { mapMasqueXmuxForForm } from './host-form'

type HostTransport = NonNullable<BaseHost['transport_settings']>
type Xhttp = NonNullable<HostTransport['xhttp_settings']>
type Tcp = NonNullable<HostTransport['tcp_settings']>

function xhttpHeaders(settings: Xhttp) {
  return {
    mode: settings.mode ?? undefined,
    no_grpc_header: settings.no_grpc_header === null ? undefined : !!settings.no_grpc_header,
    x_padding_bytes: settings.x_padding_bytes ?? undefined,
    x_padding_obfs_mode: settings.x_padding_obfs_mode === null ? undefined : !!settings.x_padding_obfs_mode,
    x_padding_key: settings.x_padding_key ?? undefined,
    x_padding_header: settings.x_padding_header ?? undefined,
    x_padding_placement: settings.x_padding_placement ?? undefined,
    x_padding_method: settings.x_padding_method ?? undefined,
    uplink_http_method: settings.uplink_http_method ?? undefined,
  }
}

function xhttpSession(settings: Xhttp) {
  return {
    session_placement: settings.session_placement ?? undefined,
    session_key: settings.session_key ?? undefined,
    session_id_table: settings.session_id_table ?? undefined,
    session_id_length: settings.session_id_length ?? undefined,
    seq_placement: settings.seq_placement ?? undefined,
    seq_key: settings.seq_key ?? undefined,
  }
}

function xhttpUpload(settings: Xhttp) {
  return {
    uplink_data_placement: settings.uplink_data_placement ?? undefined,
    uplink_data_key: settings.uplink_data_key ?? undefined,
    uplink_chunk_size: settings.uplink_chunk_size ?? undefined,
    sc_max_each_post_bytes: settings.sc_max_each_post_bytes ?? undefined,
    sc_min_posts_interval_ms: settings.sc_min_posts_interval_ms ?? undefined,
    download_settings: settings.download_settings ?? undefined,
  }
}

export function xhttpXmuxForForm(xmux: Xhttp['xmux']) {
  if (!xmux) return undefined
  return {
    max_concurrency: xmux.maxConcurrency ?? undefined,
    max_connections: xmux.maxConnections ?? undefined,
    c_max_reuse_times: xmux.cMaxReuseTimes ?? undefined,
    h_max_reusable_secs: xmux.hMaxReusableSecs ?? undefined,
    h_max_request_times: xmux.hMaxRequestTimes ?? undefined,
    h_keep_alive_period: xmux.hKeepAlivePeriod ?? undefined,
  }
}

function xhttpFields(settings: Xhttp) {
  return {
    ...xhttpHeaders(settings),
    ...xhttpSession(settings),
    ...xhttpUpload(settings),
  }
}

function toGrpc(settings: HostTransport['grpc_settings']) {
  if (!settings) return undefined
  return {
    multi_mode: settings.multi_mode === null ? undefined : !!settings.multi_mode,
    idle_timeout: settings.idle_timeout ?? undefined,
    health_check_timeout: settings.health_check_timeout ?? undefined,
    permit_without_stream: settings.permit_without_stream ?? undefined,
    initial_windows_size: settings.initial_windows_size ?? undefined,
  }
}

function toKcp(settings: HostTransport['kcp_settings']) {
  if (!settings) return undefined
  return {
    mtu: settings.mtu ?? undefined,
    tti: settings.tti ?? undefined,
    uplink_capacity: settings.uplink_capacity ?? undefined,
    downlink_capacity: settings.downlink_capacity ?? undefined,
    congestion: settings.congestion === null ? undefined : !!settings.congestion,
    read_buffer_size: settings.read_buffer_size ?? undefined,
    write_buffer_size: settings.write_buffer_size ?? undefined,
  }
}

function toTcpRequest(settings: Tcp['request']) {
  if (!settings) return undefined
  return {
    version: settings.version ?? undefined,
    method: settings.method ?? undefined,
    headers: settings.headers ?? undefined,
  }
}

function toTcpResponse(settings: Tcp['response']) {
  if (!settings) return undefined
  return {
    version: settings.version ?? undefined,
    status: settings.status ?? undefined,
    reason: settings.reason ?? undefined,
    headers: settings.headers ?? undefined,
  }
}

function toTcp(settings: HostTransport['tcp_settings']) {
  if (!settings) return undefined
  return {
    header: settings.header ?? undefined,
    request: toTcpRequest(settings.request),
    response: toTcpResponse(settings.response),
  }
}

function toWebSocket(settings: HostTransport['websocket_settings']) {
  if (!settings) return undefined
  return {
    heartbeatPeriod: settings.heartbeatPeriod ?? undefined,
  }
}

function masqueForForm(settings: HostTransport['masque_settings']) {
  if (!settings) return undefined
  return {
    remote_dns: settings.remote_dns ?? [],
    xmux: mapMasqueXmuxForForm(settings.xmux),
  }
}

function masqueForOrder(settings: HostTransport['masque_settings']) {
  if (!settings) return undefined
  return {
    remote_dns: settings.remote_dns ?? [],
    xmux: settings.xmux ?? undefined,
  }
}

function xhttpForForm(settings: HostTransport['xhttp_settings']) {
  if (!settings) return undefined
  return {
    ...xhttpFields(settings),
    xmux: xhttpXmuxForForm(settings.xmux),
  }
}

function xhttpForOrder(settings: HostTransport['xhttp_settings']) {
  if (!settings) return undefined
  return {
    ...xhttpFields(settings),
    xmux: settings.xmux ?? undefined,
  }
}

export function transportForForm(settings: BaseHost['transport_settings']) {
  if (!settings) return undefined
  return {
    masque_settings: masqueForForm(settings.masque_settings),
    xhttp_settings: xhttpForForm(settings.xhttp_settings),
    grpc_settings: toGrpc(settings.grpc_settings),
    kcp_settings: toKcp(settings.kcp_settings),
    tcp_settings: toTcp(settings.tcp_settings),
    websocket_settings: toWebSocket(settings.websocket_settings),
  }
}

export function transportForOrder(settings: BaseHost['transport_settings']) {
  if (!settings) return undefined
  return {
    masque_settings: masqueForOrder(settings.masque_settings),
    xhttp_settings: xhttpForOrder(settings.xhttp_settings),
    grpc_settings: toGrpc(settings.grpc_settings),
    kcp_settings: toKcp(settings.kcp_settings),
    tcp_settings: toTcp(settings.tcp_settings),
    websocket_settings: toWebSocket(settings.websocket_settings),
  }
}
