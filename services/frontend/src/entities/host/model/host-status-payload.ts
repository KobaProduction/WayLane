import type { BaseHost, CreateHost } from '@/shared/api/generated'
import { xhttpXmuxForForm } from './host-transport-codec'

function statusMux(settings: BaseHost['mux_settings']) {
  if (!settings?.xray) return settings
  const { xray } = settings
  return {
    ...settings,
    xray: {
      enabled: xray.enabled,
      concurrency: xray.concurrency,
      xudp_concurrency: xray.xudpConcurrency ?? undefined,
      xudp_proxy_udp_443: xray.xudpProxyUDP443 ?? undefined,
    },
  }
}

function statusTransport(settings: BaseHost['transport_settings']) {
  if (!settings?.xhttp_settings?.xmux) return settings
  const { xhttp_settings } = settings
  return {
    ...settings,
    xhttp_settings: {
      ...xhttp_settings,
      xmux: xhttpXmuxForForm(xhttp_settings.xmux),
    },
  }
}

export function hostStatusPayload(host: BaseHost): CreateHost {
  const { id: _id, ...current } = host
  return {
    ...current,
    mux_settings: statusMux(current.mux_settings),
    transport_settings: statusTransport(current.transport_settings),
    is_disabled: !host.is_disabled,
  } as CreateHost
}
