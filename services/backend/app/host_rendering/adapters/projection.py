"""Translate provider/host data into existing typed subscription output."""

import json

from app.db.models import ProxyHostSecurity
from app.models.host import BaseHost, FinalMask, TransportSettings, WireGuardHostOverrides, dump_final_mask_for_xray
from app.models.subscription import (
    GRPCTransportConfig,
    KCPTransportConfig,
    MasqueTransportConfig,
    QUICTransportConfig,
    SubscriptionInboundData,
    TCPTransportConfig,
    TLSConfig,
    WebSocketTransportConfig,
    XDriveTransportConfig,
    XHTTPTransportConfig,
)
from app.subscription.adapters.renderers.base import normalize_and_remove_none_values

from ..domain import client_finalmask, default_unless_overridden, port_candidates, string_list

_XHTTP_FIELDS = (
    "no_grpc_header", "sc_max_each_post_bytes", "sc_min_posts_interval_ms", "x_padding_bytes", "x_padding_obfs_mode",
    "x_padding_key", "x_padding_header", "x_padding_placement", "x_padding_method", "uplink_http_method",
    "session_placement", "session_key", "session_id_table", "session_id_length", "seq_placement", "seq_key",
    "uplink_data_placement", "uplink_data_key", "uplink_chunk_size",
)
_KCP_FIELDS = (
    "mtu", "tti", "uplink_capacity", "downlink_capacity", "congestion", "read_buffer_size", "write_buffer_size",
)
_XDRIVE_FIELDS = (
    "remote_folder", "service", "secrets", "segment_bytes", "flush_interval_ms", "poll_interval_ms",
    "max_poll_interval_ms", "session_ttl_seconds", "concurrency", "eager_window_ms", "hole_timeout_ms", "template",
)


def normalize_finalmask_link(final_mask_settings: FinalMask | dict | str | None) -> str | None:
    if not final_mask_settings:
        return None
    fms = None
    if isinstance(final_mask_settings, (FinalMask, dict)):
        fms = dump_final_mask_for_xray(final_mask_settings)
    elif isinstance(final_mask_settings, str):
        try:
            fms = json.loads(final_mask_settings)
        except Exception:
            return final_mask_settings
        if isinstance(fms, dict):
            fms = dump_final_mask_for_xray(fms)

    if isinstance(fms, dict):
        fms = normalize_and_remove_none_values(fms)

    if fms:
        return json.dumps(fms, separators=(",", ":"))
    return None


def _merge_fields(overrides, inbound: dict, names: tuple[str, ...]) -> dict:
    return {
        name: default_unless_overridden(getattr(overrides, name, None), inbound.get(name))
        for name in names
    }


def _ech_fields(host: BaseHost, inbound: dict) -> dict:
    ech = host.ech
    xray = ech.xray if ech else None
    mihomo = ech.mihomo if ech else None
    sing_box = ech.sing_box if ech else None
    return {
        "ech_config_list": xray.config_list if xray else None,
        "ech_query_strategy": (xray.query_strategy if xray else None) or inbound.get("echForceQuery"),
        "mihomo_ech_config": mihomo.config if mihomo else None,
        "mihomo_ech_query_server_name": mihomo.query_server_name if mihomo else None,
        "sing_box_ech_config": sing_box.config if sing_box else None,
        "sing_box_ech_query_server_name": sing_box.query_server_name if sing_box else None,
    }


def _reality_fields(inbound: dict) -> dict:
    return {
        "reality_public_key": inbound.get("pbk", ""),
        "reality_short_id": inbound.get("sid", ""),
        "reality_short_ids": inbound.get("sids", []),
        "reality_spx": inbound.get("spx") or "",
        "mldsa65_verify": inbound.get("mldsa65Verify"),
    }


def _tls_projection(host: BaseHost, inbound: dict) -> TLSConfig:
    tls = inbound.get("tls", "none") if host.security == ProxyHostSecurity.inbound_default else host.security.value
    fingerprint = host.fingerprint.value if host.fingerprint.value not in ("none", "") else inbound.get("fp")
    return TLSConfig(
        tls=tls if tls != "none" else None,
        sni=string_list(host.sni) if host.sni else string_list(inbound.get("sni", [])),
        fingerprint=fingerprint or ("chrome" if tls == "reality" else ""),
        allowinsecure=default_unless_overridden(host.allowinsecure, inbound.get("allowinsecure", False)),
        pinned_peer_cert_sha256=host.pinned_peer_cert_sha256 or inbound.get("pinnedPeerCertSha256", ""),
        verify_peer_cert_by_name=string_list(host.verify_peer_cert_by_name) if host.verify_peer_cert_by_name else [],
        alpn_list=[value.value for value in host.alpn] if host.alpn else inbound.get("alpn", []),
        **_ech_fields(host, inbound),
        **_reality_fields(inbound),
        cipher_suites=host.cipher_suites,
    )


def _host_template_overrides(host: BaseHost) -> dict | None:
    return host.subscription_templates.model_dump(exclude_none=True) if host.subscription_templates else None


def _wireguard_options(overrides: WireGuardHostOverrides, inbound: dict) -> dict:
    seconds = overrides.keepalive_seconds
    return {
        "wireguard_public_key": inbound.get("public_key", ""),
        "wireguard_pre_shared_key": inbound.get("pre_shared_key"),
        "wireguard_local_address": inbound.get("address", []) or [],
        "wireguard_allowed_ips": list(overrides.allowed_ips) if overrides.allowed_ips else ["0.0.0.0/0", "::/0"],
        "wireguard_keepalive": seconds if seconds is not None and seconds > 0 else None,
        "wireguard_mtu": default_unless_overridden(overrides.mtu, inbound.get("mtu")),
        "wireguard_reserved": overrides.reserved.strip() if overrides.reserved else inbound.get("reserved"),
        "wireguard_dns": list(overrides.dns) if overrides.dns else None,
        "wireguard_amnezia": inbound.get("amnezia") if inbound.get("engine") == "amneziawg" else None,
    }


class _HostProjection:
    def __init__(
        self, host: BaseHost, inbound: dict, download: SubscriptionInboundData | None, omit_download: bool,
    ) -> None:
        self.protocol = inbound["protocol"]
        self.host = host
        self.inbound = inbound
        ts = host.transport_settings
        self.settings = TransportSettings.model_validate(ts) if isinstance(ts, dict) and ts else ts or None
        self.network = inbound.get("network", "tcp")
        self.path = host.path or inbound.get("path", "")
        self.download = download
        self.omit_download = omit_download

    def _rendering_fields(self, final_mask, finalmask_link: str | None) -> dict:
        return {
            "remark": self.host.remark,
            "inbound_tag": self.host.inbound_tag,
            "protocol": self.protocol,
            "network": self.network,
            "fragment_settings": self.host.fragment_settings.model_dump() if self.host.fragment_settings else None,
            "noise_settings": self.host.noise_settings.model_dump() if self.host.noise_settings else None,
            "finalmask": final_mask,
            "finalmask_link": finalmask_link,
            "priority": self.host.priority,
            "status": list(self.host.status) if self.host.status else None,
            "subscription_templates": _host_template_overrides(self.host),
        }

    def _final_mask(self):
        value = self.host.final_mask_settings or client_finalmask(self.inbound.get("finalmask"))
        return value.model_dump(by_alias=True, exclude_none=True, mode="json") if isinstance(value, FinalMask) else value

    def _masque_dns(self) -> list[str]:
        if self.protocol != "masque":
            return []
        masque = self.settings.masque_settings if self.settings else None
        host_dns = masque.remote_dns if masque else None
        dns = string_list(host_dns or self.inbound.get("remote_dns"))
        return [item.strip() for item in dns if item.strip()]

    def _wireguard(self, final_mask, finalmask_link: str | None) -> SubscriptionInboundData:
        host = self.host
        options = _wireguard_options(host.wireguard_overrides or WireGuardHostOverrides(), self.inbound)
        return SubscriptionInboundData(
            **self._rendering_fields(final_mask, finalmask_link),
            **options,
            address=list(host.address) if host.address else ["{SERVER_IP}"],
            port=[host.port] if host.port else [self.inbound.get("listen_port")],
            tls_config=TLSConfig(),
            transport_config=TCPTransportConfig(path="", host=[]),
            mux_settings=None,
        )

    def build(self) -> SubscriptionInboundData:
        dns = self._masque_dns()
        final_mask = self._final_mask()
        finalmask_link = normalize_finalmask_link(final_mask)
        if self.protocol == "wireguard":
            return self._wireguard(final_mask, finalmask_link)
        return self._with_transport(dns, final_mask, finalmask_link)

    def _with_transport(self, dns: list[str], final_mask, finalmask_link: str | None) -> SubscriptionInboundData:
        tls = _tls_projection(self.host, self.inbound)
        ports = port_candidates(self.host.port, self.inbound.get("port"))
        transport = self._transport()
        return SubscriptionInboundData(
            **self._rendering_fields(final_mask, finalmask_link),
            **self._protocol_fields(),
            masque_remote_dns=dns,
            address=string_list(self.host.address) if self.host.address else [],
            port=ports,
            tls_config=tls,
            transport_config=transport,
        )

    def _protocol_fields(self) -> dict:
        host, inbound = self.host, self.inbound
        flow = inbound.get("flow", "")
        return {
            "mux_settings": host.mux_settings.model_dump(by_alias=True, exclude_none=True) if host.mux_settings else None,
            "is_2022": inbound.get("is_2022", False),
            "method": inbound.get("method", ""),
            "password": inbound.get("password", ""),
            "encryption": inbound.get("encryption", "none"),
            "vless_route": host.vless_route,
            "inbound_flow": "" if flow == "none" else flow,
            "random_user_agent": host.random_user_agent,
            "use_sni_as_host": host.use_sni_as_host,
        }

    def _transport(self):
        host = string_list(self.host.host) if self.host.host else string_list(self.inbound.get("host", []))
        common = {"path": self.path, "host": host}
        return _TRANSPORT_PROJECTORS.get(self.network, _HostProjection._default_tcp)(self, common)

    def _override_headers(self):
        return default_unless_overridden(self.host.http_headers, self.inbound.get("http_headers"))

    def _xhttp(self, common: dict):
        overrides = self.settings.xhttp_settings if self.settings else None
        mode = overrides.mode.value if overrides and overrides.mode is not None else self.inbound.get("mode", "")
        return XHTTPTransportConfig(
            **common, **_merge_fields(overrides, self.inbound, _XHTTP_FIELDS), mode=mode,
            xmux=(
                overrides.xmux.model_dump(by_alias=True, exclude_none=True)
                if overrides and overrides.xmux else self.inbound.get("xmux")
            ),
            download_settings=self._xhttp_download(overrides),
            http_headers=self._override_headers(), random_user_agent=self.host.random_user_agent,
        )

    def _xhttp_download(self, overrides):
        if self.omit_download:
            return None
        if overrides and self.download:
            return self.download
        return self.inbound.get("download_settings")

    def _grpc(self, common: dict):
        overrides = self.settings.grpc_settings if self.settings else None
        return GRPCTransportConfig(
            **common,
            multi_mode=overrides.multi_mode if overrides else False,
            idle_timeout=overrides.idle_timeout if overrides else None,
            health_check_timeout=overrides.health_check_timeout if overrides else None,
            permit_without_stream=overrides.permit_without_stream if overrides else False,
            initial_windows_size=overrides.initial_windows_size if overrides else None,
            http_headers=self.host.http_headers,
            random_user_agent=self.host.random_user_agent,
        )

    def _kcp(self, common: dict):
        overrides = self.settings.kcp_settings if self.settings else None
        fields = _merge_fields(overrides, self.inbound, _KCP_FIELDS)
        fields["congestion"] = default_unless_overridden(fields["congestion"], False)
        return KCPTransportConfig(path="", host=[], **fields)

    def _quic(self, common: dict):
        overrides = self.settings.quic_settings if self.settings else None
        return QUICTransportConfig(
            **common, header_type=overrides.header if overrides else self.inbound.get("header_type", "none"),
        )

    def _xdrive(self, common: dict):
        return XDriveTransportConfig(**{name: self.inbound.get(f"xdrive_{name}") for name in _XDRIVE_FIELDS})

    def _websocket(self, common: dict):
        overrides = self.settings.websocket_settings if self.settings else None
        return WebSocketTransportConfig(
            **common, heartbeat_period=overrides.heartbeatPeriod if overrides else None,
            http_headers=self.host.http_headers, random_user_agent=self.host.random_user_agent,
        )

    def _tcp(self, common: dict):
        overrides = self.settings.tcp_settings if self.settings else None
        header = overrides.header if overrides and overrides.header != "" else self.inbound.get("header_type", "none")
        return TCPTransportConfig(
            **common, header_type=header,
            request=overrides.request.model_dump(by_alias=True, exclude_none=True) if overrides and overrides.request else None,
            response=overrides.response.model_dump(by_alias=True, exclude_none=True) if overrides and overrides.response else None,
            http_headers=self.host.http_headers, random_user_agent=self.host.random_user_agent,
        )

    def _default_tcp(self, common: dict):
        return TCPTransportConfig(
            **common, header_type=self.inbound.get("header_type", "none"),
            http_headers=self.host.http_headers, random_user_agent=self.host.random_user_agent,
        )

    def _masque(self, common: dict):
        overrides = self.settings.masque_settings if self.settings else None
        return MasqueTransportConfig(
            **common, http_headers=self._override_headers(),
            xmux=overrides.xmux.model_dump(by_alias=True, exclude_none=True) if overrides and overrides.xmux else None,
        )


_TRANSPORT_PROJECTORS = {
    "xhttp": _HostProjection._xhttp, "splithttp": _HostProjection._xhttp,
    "grpc": _HostProjection._grpc, "gun": _HostProjection._grpc,
    "kcp": _HostProjection._kcp, "quic": _HostProjection._quic, "xdrive": _HostProjection._xdrive,
    "ws": _HostProjection._websocket, "websocket": _HostProjection._websocket, "httpupgrade": _HostProjection._websocket,
    "tcp": _HostProjection._tcp, "raw": _HostProjection._tcp, "http": _HostProjection._tcp, "h2": _HostProjection._tcp,
    "masque": _HostProjection._masque,
}


def project_subscription_inbound(
    host: BaseHost, inbound: dict, download: SubscriptionInboundData | None, omit_download: bool,
) -> SubscriptionInboundData:
    return _HostProjection(host, inbound, download, omit_download).build()
