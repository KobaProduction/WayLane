import json
import re
from random import choice

from app.models.subscription import (
    GRPCTransportConfig,
    SubscriptionInboundData,
    TCPTransportConfig,
    TLSConfig,
    WebSocketTransportConfig,
)

from .base import BaseSubscription, dumps_compact


class SingBoxConfiguration(BaseSubscription):
    def __init__(
        self,
        singbox_template_content: str | None = None,
        user_agent_template_content: str | None = None,
        grpc_user_agent_template_content: str | None = None,
    ):
        super().__init__(
            user_agent_template_content=user_agent_template_content,
            grpc_user_agent_template_content=grpc_user_agent_template_content,
        )
        self.config = json.loads(singbox_template_content) if singbox_template_content else {}
        self.config.setdefault("endpoints", [])
        self.config.setdefault("outbounds", [])

        # Registry for transport handlers
        self.transport_handlers = self._transport_handlers()

        # Registry for protocol builders
        self.protocol_handlers = self._protocol_handlers()

    def _protocol_handlers(self) -> dict:
        return {
            "vmess": self._build_vmess,
            "vless": self._build_vless,
            "trojan": self._build_trojan,
            "shadowsocks": self._build_shadowsocks,
            "hysteria": self._build_hysteria,
            "wireguard": self._build_wireguard,
        }

    def _transport_handlers(self) -> dict:
        return {
            "http": self._transport_http,
            "ws": self._transport_ws,
            "grpc": self._transport_grpc,
            "gun": self._transport_grpc,
            "httpupgrade": self._transport_httpupgrade,
            "h2": self._transport_http,
            "h3": self._transport_http,
            "raw": self._transport_http,
        }

    def add_outbound(self, outbound_data):
        self.config["outbounds"].append(outbound_data)

    def add_endpoint(self, endpoint_data):
        self.config["endpoints"].append(endpoint_data)

    def render(self):
        self._finalize_config()
        return dumps_compact(self.config)

    def _finalize_config(self):
        proxy_types = ("vmess", "vless", "trojan", "shadowsocks", "hysteria2", "tuic", "http", "ssh")
        endpoint_tags = [endpoint["tag"] for endpoint in self.config.get("endpoints", []) if endpoint.get("tag")]
        urltest_tags = self._outbound_tags(proxy_types) + endpoint_tags
        selector_tags = self._outbound_tags((*proxy_types, "urltest")) + endpoint_tags
        for outbound in self.config["outbounds"]:
            if outbound.get("type") == "urltest":
                outbound["outbounds"] = urltest_tags
            elif outbound.get("type") == "selector":
                outbound["outbounds"] = selector_tags

    def _outbound_tags(self, types: tuple[str, ...]) -> list[str]:
        return [outbound["tag"] for outbound in self.config["outbounds"] if outbound["type"] in types]

    def add(self, remark: str, address: str, inbound: SubscriptionInboundData, settings: dict):
        """Add outbound using registry pattern"""
        # Not supported by sing-box
        if inbound.network in ("kcp", "splithttp", "xhttp"):
            return
        if inbound.network == "quic" and getattr(inbound.transport_config, "header_type", "none") != "none":
            return

        remark = self._remark_validation(remark)
        self.proxy_remarks.append(remark)

        # Get protocol handler from registry
        handler = self.protocol_handlers.get(inbound.protocol)
        if not handler:
            return

        # Build outbound or WireGuard endpoint (sing-box 1.11+)
        built = handler(remark=remark, address=address, inbound=inbound, settings=settings)
        if built:
            if inbound.protocol == "wireguard":
                self.add_endpoint(built)
            else:
                self.add_outbound(built)

    # ========== Transport Handlers ==========

    def _transport_http(self, config: TCPTransportConfig, path: str, network: str) -> dict:
        """Handle HTTP/H2/H3 transport - only gets TCP config"""
        host = config.host if isinstance(config.host, str) else (config.host[0] if config.host else "")

        transport = {
            "type": network if network in ("http", "h2", "h3") else "http",
            "idle_timeout": "15s",
            "ping_timeout": "15s",
            "path": path,
            "host": [host] if host else None,
        }

        if config.header_type == "http" and config.request:
            # Filter out invalid fields for singbox transport
            request_config = {k: v for k, v in config.request.items() if k != "version"}
            transport.update(request_config)
        else:
            transport["headers"] = {k: [v] for k, v in config.http_headers.items()} if config.http_headers else {}

        if config.random_user_agent:
            transport.setdefault("headers", {})["Subscription-Agent"] = choice(self.user_agent_list)

        return self._normalize_and_remove_none_values(transport)

    def _transport_ws(self, config: WebSocketTransportConfig, path: str) -> dict:
        """Handle WebSocket transport - only gets WS config"""
        host = config.host if isinstance(config.host, str) else (config.host[0] if config.host else "")

        # Parse early data from path
        max_early_data = None
        early_data_header_name = None
        if "?ed=" in path:
            path, ed_part = path.split("?ed=")
            max_early_data = int(ed_part.split("/")[0])
            early_data_header_name = "Sec-WebSocket-Protocol"

        transport = {
            "type": "ws",
            "headers": {k: [v] for k, v in config.http_headers.items()} if config.http_headers else {},
            "path": path,
            "max_early_data": max_early_data,
            "early_data_header_name": early_data_header_name,
        }
        transport["headers"]["host"] = [host] if host else None

        if config.random_user_agent:
            transport["headers"]["Subscription-Agent"] = [choice(self.user_agent_list)]

        return self._normalize_and_remove_none_values(transport)

    def _transport_grpc(self, config: GRPCTransportConfig, path: str) -> dict:
        """Handle GRPC transport - only gets GRPC config"""
        return self._normalize_and_remove_none_values(
            {
                "type": "grpc",
                "service_name": path,
                "idle_timeout": f"{config.idle_timeout}s" if config.idle_timeout else "15s",
                "ping_timeout": f"{config.health_check_timeout}s" if config.health_check_timeout else "15s",
                "permit_without_stream": config.permit_without_stream,
            }
        )

    def _transport_httpupgrade(self, config: WebSocketTransportConfig, path: str) -> dict:
        """Handle HTTPUpgrade transport - only gets WS config (similar to WS)"""
        host = config.host if isinstance(config.host, str) else (config.host[0] if config.host else "")
        if "?ed=" in path:
            path, _ = path.split("?ed=")

        transport = {
            "type": "httpupgrade",
            "headers": {k: [v] for k, v in config.http_headers.items()} if config.http_headers else {},
            "host": host,
            "path": path,
        }

        if config.random_user_agent:
            transport["headers"]["Subscription-Agent"] = [choice(self.user_agent_list)]

        return self._normalize_and_remove_none_values(transport)

    def _apply_transport(self, network: str, inbound: SubscriptionInboundData, path: str) -> dict | None:
        """Apply transport settings using registry pattern"""
        # Map network types
        if network in ("tcp", "raw") and getattr(inbound.transport_config, "header_type", "none") == "http":
            network = "http"

        # For pure TCP connections without HTTP headers, don't add transport config
        if network in ("tcp", "raw") and getattr(inbound.transport_config, "header_type", "none") != "http":
            return None

        handler = self.transport_handlers.get(network)
        if not handler:
            return None

        # Pass only the config this transport needs
        if network in ("http", "h2", "h3", "raw", "tcp"):
            return handler(inbound.transport_config, path, network)
        else:
            return handler(inbound.transport_config, path)

    def _apply_tls(self, tls_config: TLSConfig, fragment_settings: dict | None = None) -> dict:
        """Apply TLS settings and optional transport fragmentation."""
        config = {
            "enabled": tls_config.tls in ("tls", "reality"),
            "server_name": self._tls_server_name(tls_config),
            "insecure": tls_config.allowinsecure,
            "certificate_public_key_sha256": (
                [tls_config.pinned_peer_cert_sha256] if tls_config.pinned_peer_cert_sha256 else None
            ),
            "utls": self._tls_fingerprint(tls_config),
            "alpn": tls_config.alpn_singbox,
            "ech": self._tls_ech(tls_config),
            "reality": self._tls_reality(tls_config),
        }
        if fragment_settings and (fragment := fragment_settings.get("sing_box")):
            config.update(fragment)
        return self._normalize_and_remove_none_values(config)

    @staticmethod
    def _tls_server_name(tls_config: TLSConfig):
        if isinstance(tls_config.sni, str):
            return tls_config.sni
        return tls_config.sni[0] if tls_config.sni else None

    @staticmethod
    def _tls_fingerprint(tls_config: TLSConfig) -> dict | None:
        fingerprint = "chrome" if tls_config.fingerprint == "unsafe" else tls_config.fingerprint
        if not fingerprint and tls_config.tls != "reality":
            return None
        return {"enabled": True, "fingerprint": fingerprint}

    def _tls_ech(self, tls_config: TLSConfig) -> dict | None:
        config = self._format_ech_config(tls_config.sing_box_ech_config)
        query_name = tls_config.sing_box_ech_query_server_name
        if not config and not query_name:
            return None
        # The query name is supported by sing-box 1.13+ only.
        return {"enabled": True, "config": config, "query_server_name": query_name}

    @staticmethod
    def _tls_reality(tls_config: TLSConfig) -> dict | None:
        if tls_config.tls != "reality":
            return None
        return {
            "enabled": True, "public_key": tls_config.reality_public_key, "short_id": tls_config.reality_short_id,
        }

    @staticmethod
    def _format_ech_config(ech_config: str | None) -> list[str] | None:
        """Convert a base64 or PEM ECH config to sing-box's PEM line-array format."""
        if not ech_config or not (raw_config := ech_config.strip()):
            return None

        if raw_config.startswith("-----BEGIN"):
            return raw_config.splitlines()

        return ["-----BEGIN ECH CONFIGS-----", raw_config, "-----END ECH CONFIGS-----"]

    # ========== Protocol Builders ==========

    def _build_vmess(self, remark: str, address: str, inbound: SubscriptionInboundData, settings: dict) -> dict:
        """Build VMess outbound"""
        return self._build_outbound(
            protocol_type="vmess",
            remark=remark,
            address=address,
            inbound=inbound,
            user_settings={"uuid": str(settings["id"]), "alter_id": 0},
        )

    def _build_vless(self, remark: str, address: str, inbound: SubscriptionInboundData, settings: dict) -> dict:
        """Build VLESS outbound"""
        # Handle vless-route if needed (only affects ID)
        id = str(settings["id"])
        if inbound.vless_route:
            id = self.vless_route(id, inbound.vless_route)
        user_settings = {"uuid": id}

        if flow := inbound.inbound_flow:
            user_settings["flow"] = flow

        return self._build_outbound(
            protocol_type="vless",
            remark=remark,
            address=address,
            inbound=inbound,
            user_settings=user_settings,
        )

    def _build_trojan(self, remark: str, address: str, inbound: SubscriptionInboundData, settings: dict) -> dict:
        """Build Trojan outbound"""
        return self._build_outbound(
            protocol_type="trojan",
            remark=remark,
            address=address,
            inbound=inbound,
            user_settings={"password": settings["password"]},
        )

    def _build_shadowsocks(self, remark: str, address: str, inbound: SubscriptionInboundData, settings: dict) -> dict:
        """Build Shadowsocks outbound"""
        method, password = self.detect_shadowsocks_2022(
            inbound.is_2022,
            inbound.method,
            settings["method"],
            getattr(inbound, "password", None),
            settings["password"],
        )

        config = {
            "type": "shadowsocks",
            "tag": remark,
            "server": address,
            "server_port": self._select_port(inbound.port),
            "method": method,
            "password": password,
        }

        return self._normalize_and_remove_none_values(config)

    def _build_hysteria(self, remark: str, address: str, inbound: SubscriptionInboundData, settings: dict) -> dict:
        """Build Hysteria outbound."""
        config = {
            "type": "hysteria2",
            "tag": remark,
            "server": address,
            "server_port": self._select_port(inbound.port),
            "password": settings["auth"],
        }
        obfs_password, quic_params = self._get_hysteria_data_from_finalmask(inbound.finalmask)
        if obfs_password:
            config["obfs"] = {"type": "salamander", "password": obfs_password}
        config.update(self._hysteria_quic_fields(quic_params))
        if inbound.tls_config.tls in ("tls", "reality"):
            config["tls"] = self._apply_tls(inbound.tls_config, inbound.fragment_settings)
        return self._normalize_and_remove_none_values(config)

    @staticmethod
    def _hysteria_hops(udp_hop: dict) -> dict:
        values = {}
        hop_ports = udp_hop.get("ports")
        if hop_ports:
            values["server_ports"] = [hop_ports] if isinstance(hop_ports, str) else hop_ports
        hop_iv = udp_hop.get("hopInterval") or udp_hop.get("interval")
        if hop_iv:
            values["hop_interval"] = f"{str(hop_iv).rstrip('s')}s"
        hop_max = udp_hop.get("hopIntervalMax") or udp_hop.get("hop_interval_max")
        if hop_max:
            values["hop_interval_max"] = f"{str(hop_max).rstrip('s')}s"
        return values

    def _hysteria_quic_fields(self, quic_params: dict) -> dict:
        config = self._hysteria_hops(quic_params.get("udpHop") or {})
        bbr_profile = quic_params.get("bbrProfile") or quic_params.get("bbr_profile")
        if bbr_profile:
            config["bbr_profile"] = bbr_profile
        config["brutal_debug"] = quic_params.get("debug", False)
        config["up_mbps"] = self._numeric_rate(quic_params.get("brutalUp"))
        config["down_mbps"] = self._numeric_rate(quic_params.get("brutalDown"))
        return config

    @staticmethod
    def _numeric_rate(value) -> str | None:
        match = re.search(r"(\d+(?:\.\d+)?)", str(value))
        return match.group(1) if match else None

    def _build_wireguard(
        self, remark: str, address: str, inbound: SubscriptionInboundData, settings: dict
    ) -> dict | None:
        """Build WireGuard endpoint for sing-box subscriptions (replaces deprecated outbound)."""
        # AWG 3.1 needs matching obfuscation fields. Never emit an
        # unusable legacy WireGuard profile in unsupported formats.
        if inbound.wireguard_amnezia is not None:
            return None

        private_key = settings.get("private_key", "")
        peer_ips = list(settings.get("peer_ips") or [])
        public_key = inbound.wireguard_public_key
        if not private_key or not peer_ips or not public_key:
            return None

        peer = self._wireguard_peer(address, inbound, public_key)

        endpoint = {
            "type": "wireguard",
            "tag": remark,
            "system": True,
            "name": "wg0",
            "mtu": inbound.wireguard_mtu,
            "address": peer_ips,
            "private_key": private_key,
            "peers": [self._normalize_and_remove_none_values(peer)],
        }

        return self._normalize_and_remove_none_values(endpoint)

    def _wireguard_peer(self, address: str, inbound: SubscriptionInboundData, public_key: str) -> dict:
        return {
            "address": address,
            "port": self._select_port(inbound.port),
            "public_key": public_key,
            "pre_shared_key": inbound.wireguard_pre_shared_key or None,
            "allowed_ips": inbound.wireguard_allowed_ips or ["0.0.0.0/0", "::/0"],
            "persistent_keepalive_interval": inbound.wireguard_keepalive,
            "reserved": self._parse_wireguard_reserved(inbound.wireguard_reserved),
        }

    def _build_outbound(
        self,
        protocol_type: str,
        remark: str,
        address: str,
        inbound: SubscriptionInboundData,
        user_settings: dict,
    ) -> dict:
        """Generic outbound builder"""
        network, path = self._outbound_transport(inbound)
        config = {
            "type": protocol_type,
            "tag": remark,
            "server": address,
            "server_port": self._select_port(inbound.port),
            **user_settings,
        }

        # Add transport
        if network in ("http", "tcp", "raw", "ws", "quic", "grpc", "httpupgrade", "h2", "h3"):
            transport = self._apply_transport(network, inbound, path)
            if transport:
                config["transport"] = transport

        # Add TLS
        if inbound.tls_config.tls in ("tls", "reality"):
            config["tls"] = self._apply_tls(inbound.tls_config, inbound.fragment_settings)

        self._apply_multiplex(config, inbound.mux_settings)
        return self._normalize_and_remove_none_values(config)

    def _outbound_transport(self, inbound: SubscriptionInboundData) -> tuple[str, str]:
        network = inbound.network
        path = inbound.transport_config.path
        if network in ("grpc", "gun"):
            path = self.get_grpc_gun(path)
        if network in ("h2", "h3"):
            inbound.tls_config.alpn_list = [network]
            network = "http"
        return network, path

    def _apply_multiplex(self, config: dict, settings: dict | None) -> None:
        mux = settings.get("sing_box") if settings else None
        if not mux or not mux.get("enable"):
            return
        values = {key: value for key, value in mux.items() if key != "enable"}
        values["enabled"] = True
        if "brutal" in values:
            brutal = values["brutal"]
            if brutal and brutal.get("enable"):
                values["brutal"] = {"enabled": True, **{k: v for k, v in brutal.items() if k != "enable"}}
            else:
                values.pop("brutal", None)
        config["multiplex"] = self._normalize_and_remove_none_values(values)

    def _select_port(self, port: int | str) -> int:
        """Select a random port if multiple are provided"""
        if isinstance(port, str):
            ports = port.split(",")
            return int(choice(ports))
        return port

    @staticmethod
    def _parse_wireguard_reserved(reserved: str | None) -> list[int] | None:
        """Parse WireGuard reserved bytes from common persisted string formats."""
        if not reserved:
            return None

        raw = reserved.strip()
        if not raw:
            return None

        if raw.startswith("[") and raw.endswith("]"):
            raw = raw[1:-1]

        values: list[int] = []
        for part in raw.split(","):
            piece = part.strip()
            if not piece:
                continue
            try:
                values.append(int(piece))
            except ValueError:
                return None

        return values or None
