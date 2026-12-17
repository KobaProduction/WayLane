import json
from copy import deepcopy
from random import choice

from pydantic import BaseModel

from app.models.host import FinalMask, dump_final_mask_for_xray
from app.models.subscription import (
    GRPCTransportConfig,
    KCPTransportConfig,
    MasqueProtocolData,
    MasqueTransportConfig,
    QUICTransportConfig,
    SubscriptionInboundData,
    TCPTransportConfig,
    TLSConfig,
    WebSocketTransportConfig,
    XDriveTransportConfig,
    XHTTPTransportConfig,
)

from .base import BaseSubscription, dumps_compact


class XrayConfiguration(BaseSubscription):
    def __init__(
        self,
        xray_template_content: str | None = None,
        user_agent_template_content: str | None = None,
        grpc_user_agent_template_content: str | None = None,
    ):
        """Initialize an empty subscription builder from optional JSON templates.

        The Xray template is the base for each added configuration. The user
        agent templates provide lists for transports that select user agents.
        Missing or empty template content uses empty defaults. Malformed JSON
        in any template propagates as ``json.JSONDecodeError``.
        """
        super().__init__(
            user_agent_template_content=user_agent_template_content,
            grpc_user_agent_template_content=grpc_user_agent_template_content,
        )
        self.config = []
        self.template = json.loads(xray_template_content) if xray_template_content else {}

        self.transport_handlers = self._registered_transports()
        self.protocol_handlers = self._registered_protocols()

    def _registered_transports(self) -> dict:
        return {
            "ws": self._transport_ws, "httpupgrade": self._transport_httpupgrade,
            "splithttp": self._transport_xhttp, "xhttp": self._transport_xhttp, "xdrive": self._transport_xdrive,
            "quic": self._transport_quic, "grpc": self._transport_grpc, "gun": self._transport_grpc,
            "tcp": self._transport_tcp, "raw": self._transport_tcp, "kcp": self._transport_kcp,
            "h2": self._transport_http, "masque": self._transport_masque,
        }

    def _registered_protocols(self) -> dict:
        return {
            "vmess": self._build_vmess, "vless": self._build_vless, "trojan": self._build_trojan,
            "shadowsocks": self._build_shadowsocks, "hysteria": self._build_hysteria,
            "masque": self._build_masque, "wireguard": self._build_wireguard,
        }

    def add_config(self, remarks, outbounds, template_content: str | None = None):
        json_template = json.loads(template_content) if template_content is not None else self.template.copy()
        json_template["remarks"] = remarks
        json_template["outbounds"] = outbounds + json_template["outbounds"]
        self.config.append(json_template)

    def render(self):
        return dumps_compact(self.config)

    def add(
        self,
        remark: str,
        address: str,
        inbound: SubscriptionInboundData,
        settings: dict,
        template_content: str | None = None,
    ):
        """Add outbound using registry pattern"""

        # Get protocol handler from registry
        handler = self.protocol_handlers.get(inbound.protocol)
        if not handler:
            return

        # Build outbound(s)
        result = handler(address=address, inbound=inbound, settings=settings)
        if not result:
            return

        # Handle different return types
        if isinstance(result, tuple):
            # VMess, VLESS, Trojan, Shadowsocks, WireGuard return (main_outbound, extra_outbounds_list)
            main_outbound, extra_outbounds = result
            all_outbounds = [main_outbound] + extra_outbounds
        else:
            all_outbounds = [result]

        self.add_config(remarks=remark, outbounds=all_outbounds, template_content=template_content)

    def add_balancer(
        self,
        *,
        balancer_id: int,
        name: str,
        members: list[tuple[str, SubscriptionInboundData, dict]],
        strategy: str,
        probe_interval: int = 60,
    ) -> bool:
        """Build one independent Xray client profile from authorized host outbounds.

        Each member retains its own transport, TLS and user credentials.
        Auxiliary dialer outbounds receive unique tags, preventing collisions.
        Other client formats cannot represent Xray routing balancers.
        """
        tag = f"wlb-{balancer_id}"
        prefix = f"{tag}-member-"
        outbounds, eligible = self._balancer_members(members, tag, prefix)
        if eligible < 2:
            return False
        config = deepcopy(self.template)
        config["remarks"] = name
        config["outbounds"] = outbounds + config.get("outbounds", [])
        self._route_balancer(config, tag, prefix, strategy)
        self._configure_balancer_probe(config, prefix, strategy, probe_interval)
        self.config.append(config)
        return True

    def _balancer_members(self, members: list[tuple[str, SubscriptionInboundData, dict]], tag: str, prefix: str):
        outbounds, eligible = [], 0
        for index, (address, inbound, settings) in enumerate(members):
            if (handler := self.protocol_handlers.get(inbound.protocol)) is None:
                continue
            result = handler(address=address, inbound=inbound, settings=settings)
            if not result:
                continue
            main, extras = result if isinstance(result, tuple) else (result, [])
            if not isinstance(main, dict) or not main:
                continue
            primary = {**main, "tag": f"{prefix}{index}"}
            renamed, aliases = self._rename_balancer_dialers(extras, tag, index)
            self._rewrite_balancer_proxy(primary, aliases)
            outbounds.extend([*renamed, primary])
            eligible += 1
        return outbounds, eligible

    @staticmethod
    def _rename_balancer_dialers(extras: list, tag: str, member_index: int):
        outbounds, aliases = [], {}
        for extra_index, extra in enumerate(extras):
            old = extra.get("tag")
            if old:
                new = f"{tag}-aux-{member_index}-{extra_index}"
                aliases[old] = new
                outbounds.append({**extra, "tag": new})
        return outbounds, aliases

    @staticmethod
    def _rewrite_balancer_proxy(outbound: dict, aliases: dict) -> None:
        sockopt = (outbound.get("streamSettings") or {}).get("sockopt")
        if isinstance(sockopt, dict) and sockopt.get("dialerProxy") in aliases:
            outbound["streamSettings"] = {
                **outbound["streamSettings"],
                "sockopt": {**sockopt, "dialerProxy": aliases[sockopt["dialerProxy"]]},
            }

    @staticmethod
    def _route_balancer(config: dict, tag: str, prefix: str, strategy: str) -> None:
        routing = config.setdefault("routing", {})
        rule = {"type": "field", "network": "tcp,udp", "balancerTag": tag}
        rules = routing.setdefault("rules", [])
        # Keep specific rules ahead of this fallback.
        for position, existing in enumerate(rules):
            if (
                existing.get("type") == "field"
                and set(existing) <= {"type", "network", "outboundTag", "balancerTag"}
                and existing.get("network", "tcp,udp") in ("tcp,udp", "udp,tcp")
            ):
                rules.insert(position, rule)
                break
        else:
            rules.append(rule)
        routing.setdefault("balancers", []).append({"tag": tag, "selector": [prefix], "strategy": {"type": strategy}})

    @staticmethod
    def _configure_balancer_probe(config: dict, prefix: str, strategy: str, interval: int) -> None:
        url = "https://www.gstatic.com/generate_204"
        if strategy == "leastPing":
            config["observatory"] = {
                "subjectSelector": [prefix], "probeUrl": url, "probeInterval": f"{interval}s", "enableConcurrency": True,
            }
        elif strategy == "leastLoad":
            config["burstObservatory"] = {
                "subjectSelector": [prefix],
                "pingConfig": {
                    "destination": url, "interval": f"{interval}s", "sampling": 5, "timeout": "5s", "httpMethod": "HEAD",
                },
            }

    # ========== Transport Handlers (Registry Methods) ==========

    def _transport_ws(self, config: WebSocketTransportConfig, path: str) -> dict:
        """Handle WebSocket transport - only gets WS config"""
        host = config.host if isinstance(config.host, str) else (config.host[0] if config.host else "")

        ws_settings = {
            "headers": config.http_headers if config.http_headers else {},
            "heartbeatPeriod": config.heartbeat_period,
            "path": path,
            "host": host,
        }

        if config.random_user_agent:
            ws_settings["headers"]["Subscription-Agent"] = choice(self.user_agent_list)

        return self._normalize_and_remove_none_values(ws_settings)

    def _transport_httpupgrade(self, config: WebSocketTransportConfig, path: str) -> dict:
        """Handle HTTPUpgrade transport - only gets WS config"""
        host = config.host if isinstance(config.host, str) else (config.host[0] if config.host else "")

        httpupgrade_settings = {
            "headers": config.http_headers if config.http_headers else {},
            "path": path,
            "host": host,
        }

        if config.random_user_agent:
            httpupgrade_settings["headers"]["Subscription-Agent"] = choice(self.user_agent_list)

        return self._normalize_and_remove_none_values(httpupgrade_settings)

    def _transport_xhttp(self, config: XHTTPTransportConfig, path: str) -> dict:
        """Render Xray xHTTP/SplitHTTP settings and select the protocol-appropriate User-Agent."""
        host = self._first_host(config.host)
        extra = self._xhttp_extra(config)
        if config.random_user_agent:
            grpc = config.mode in ("stream-one", "stream-up") and not config.no_grpc_header
            extra["headers"]["Subscription-Agent"] = choice(self.grpc_user_agent_data if grpc else self.user_agent_list)
        return self._normalize_and_remove_none_values({
            "mode": config.mode, "path": path or None, "host": host or None, "extra": extra,
        })

    @staticmethod
    def _first_host(hosts: str | list | None) -> str:
        return hosts if isinstance(hosts, str) else hosts[0] if hosts else ""

    def _xhttp_extra(self, config: XHTTPTransportConfig) -> dict:
        return {
            "headers": config.http_headers if config.http_headers else {},
            "scMaxEachPostBytes": config.sc_max_each_post_bytes,
            "scMinPostsIntervalMs": config.sc_min_posts_interval_ms,
            "xPaddingBytes": config.x_padding_bytes, "xPaddingObfsMode": config.x_padding_obfs_mode,
            "xPaddingKey": config.x_padding_key, "xPaddingHeader": config.x_padding_header,
            "xPaddingPlacement": config.x_padding_placement, "xPaddingMethod": config.x_padding_method,
            "uplinkHTTPMethod": config.uplink_http_method,
            **self._xhttp_session_options(config),
            "noGRPCHeader": config.no_grpc_header, "xmux": config.xmux,
            "downloadSettings": self._xhttp_download_config(config.download_settings) if config.download_settings else None,
        }

    @staticmethod
    def _xhttp_session_options(config: XHTTPTransportConfig) -> dict:
        return {
            "sessionIDPlacement": config.session_placement, "sessionIDKey": config.session_key,
            "sessionIDTable": config.session_id_table, "sessionIDLength": config.session_id_length,
            "seqPlacement": config.seq_placement, "seqKey": config.seq_key,
            "uplinkDataPlacement": config.uplink_data_placement, "uplinkDataKey": config.uplink_data_key,
            "uplinkChunkSize": config.uplink_chunk_size,
        }

    @staticmethod
    def _transport_xdrive(config: XDriveTransportConfig, path: str) -> dict:
        """Build XDrive transport settings using Xray's camelCase JSON keys."""
        return config.model_dump(by_alias=True, exclude_none=True, exclude={"path", "host"})

    def _xhttp_download_config(self, download_settings: SubscriptionInboundData | dict) -> dict:
        if isinstance(download_settings, dict):
            return download_settings
        return self._download_config(download_settings)

    def _transport_grpc(self, config: GRPCTransportConfig, path: str) -> dict:
        """Handle GRPC transport - only gets GRPC config"""
        host = config.host if isinstance(config.host, str) else (config.host[0] if config.host else "")

        grpc_settings = {
            "idle_timeout": config.idle_timeout if config.idle_timeout is not None else 60,
            "health_check_timeout": config.health_check_timeout if config.health_check_timeout is not None else 20,
            "permit_without_stream": config.permit_without_stream,
            "initial_windows_size": config.initial_windows_size if config.initial_windows_size is not None else 35538,
            "serviceName": path,
            "authority": host,
            "multiMode": config.multi_mode,
        }

        if config.http_headers and "user-agent" in config.http_headers:
            grpc_settings["user_agent"] = config.http_headers["user-agent"]

        if config.random_user_agent:
            grpc_settings["user_agent"] = choice(self.grpc_user_agent_data)

        return self._normalize_and_remove_none_values(grpc_settings)

    def _transport_tcp(self, config: TCPTransportConfig, path: str) -> dict:
        """Build a TCP header and apply configured request overrides."""
        host = self._first_host(config.host)
        header = self._tcp_header(config)
        if path or host or config.random_user_agent:
            self._update_tcp_request(header.setdefault("request", {}), path, host, config.random_user_agent)
        return self._normalize_and_remove_none_values({"header": header})

    @staticmethod
    def _tcp_header(config: TCPTransportConfig) -> dict:
        header = {"type": config.header_type}
        if config.header_type != "http":
            return header
        header["request"] = config.request or {
            "version": "1.1", "method": "GET", "path": ["/"],
            "headers": {
                "Host": [], "Subscription-Agent": [], "Accept-Encoding": ["gzip, deflate"],
                "Connection": ["keep-alive"], "Pragma": "no-cache",
            },
        }
        header["response"] = config.response or {
            "version": "1.1", "status": "200", "reason": "OK",
            "headers": {
                "Content-Type": ["application/octet-stream", "video/mpeg"], "Transfer-Encoding": ["chunked"],
                "Connection": ["keep-alive"], "Pragma": "no-cache",
            },
        }
        return header

    def _update_tcp_request(self, request: dict, path: str, host: str, random_user_agent: bool) -> None:
        if (random_user_agent or host) and request.get("headers") is None:
            request["headers"] = {}
        if path:
            request["path"] = [path]
        if host:
            request["headers"]["Host"] = [host]
        if random_user_agent:
            request["headers"]["Subscription-Agent"] = [choice(self.user_agent_list)]

    def _transport_http(self, config: TCPTransportConfig, path: str) -> dict:
        """Handle HTTP (h2) transport - only gets TCP config"""
        host = config.host if isinstance(config.host, str) else (config.host[0] if config.host else "")

        http_settings = {
            "headers": {k: [v] for k, v in config.http_headers.items()} if config.http_headers else {},
            "path": path,
            "host": [host] if host else [],
        }

        if config.random_user_agent:
            http_settings["headers"]["Subscription-Agent"] = [choice(self.user_agent_list)]

        return self._normalize_and_remove_none_values(http_settings)

    def _transport_masque(self, config: MasqueTransportConfig, path: str) -> dict:
        """Build MASQUE transport settings using the supplied path.

        Use the first host when multiple hosts are supplied, and omit an empty
        host, path, or header mapping from the returned settings.
        """
        host = config.host if isinstance(config.host, str) else (config.host[0] if config.host else "")
        return self._normalize_and_remove_none_values(
            {
                "host": host,
                "path": path or None,
                "headers": config.http_headers or None,
                "xmux": config.xmux or None,
            }
        )

    def _transport_quic(self, config: QUICTransportConfig, path: str) -> dict:
        """Handle QUIC transport - only gets QUIC config"""
        host = config.host if isinstance(config.host, str) else (config.host[0] if config.host else "")

        return self._normalize_and_remove_none_values(
            {
                "security": host,
                "header": {"type": config.header_type},
                "key": path,
            }
        )

    def _transport_kcp(self, config: KCPTransportConfig, path: str) -> dict:
        """Handle KCP transport - only gets KCP config"""
        return self._normalize_and_remove_none_values(
            {
                "mtu": config.mtu if config.mtu is not None else 1350,
                "tti": config.tti if config.tti is not None else 50,
                "uplinkCapacity": config.uplink_capacity if config.uplink_capacity is not None else 5,
                "downlinkCapacity": config.downlink_capacity if config.downlink_capacity is not None else 20,
                "congestion": config.congestion,
                "readBufferSize": config.read_buffer_size if config.read_buffer_size is not None else 2,
                "writeBufferSize": config.write_buffer_size if config.write_buffer_size is not None else 2,
            }
        )

    def _apply_transport(self, network: str, inbound: SubscriptionInboundData, path: str) -> dict | None:
        """Apply transport settings using registry pattern"""
        handler = self.transport_handlers.get(network)
        if not handler:
            return None

        # Use stored config instance
        return handler(inbound.transport_config, path)

    def _apply_tls(self, tls_config: TLSConfig, security: str) -> dict:
        """Select wire fields for REALITY or ordinary TLS."""
        sni = self._first_host(tls_config.sni) if tls_config.sni is not None else None
        payload = self._reality_fields(tls_config, sni) if security == "reality" else self._tls_fields(tls_config, sni)
        return self._normalize_and_remove_none_values(payload)

    @staticmethod
    def _reality_fields(config: TLSConfig, sni: str | None) -> dict:
        return {
            "serverName": sni, "fingerprint": config.fingerprint, "show": False,
            "publicKey": config.reality_public_key, "shortId": config.reality_short_id,
            "spiderX": config.reality_spx, "mldsa65Verify": config.mldsa65_verify,
        }

    @staticmethod
    def _tls_fields(config: TLSConfig, sni: str | None) -> dict:
        tls = {
            "serverName": sni, "allowInsecure": config.allowinsecure, "show": False,
            "fingerprint": config.fingerprint, "echConfigList": config.ech_config_list, "echForceQuery": config.ech_query_strategy,
            "pinnedPeerCertSha256": config.pinned_peer_cert_sha256,
            "verifyPeerCertByName": ",".join(config.verify_peer_cert_by_name) if config.verify_peer_cert_by_name else "",
            "cipherSuites": config.cipher_suites if config.fingerprint == "unsafe" else "",
        }
        if config.alpn_list:
            tls["alpn"] = config.alpn_list
        return tls

    def make_dialer_outbound(
        self, fragment: dict | None = None, noises: dict | None = None, dialer_tag: str = "dialer"
    ) -> dict | None:
        """
        Create Freedom protocol outbound with fragment/noise settings.
        This is the CORRECT way to handle fragment/noise in xray-core.
        """
        xray_noises = noises.get("xray", []) if noises else []
        dialer_settings = {
            "fragment": fragment.get("xray") if fragment else None,
            "noises": [{self.snake_to_camel(k): v for k, v in noise.items()} for noise in xray_noises] or None,
        }
        dialer_settings = self._normalize_and_remove_none_values(dialer_settings)

        if dialer_settings:
            return {"tag": dialer_tag, "protocol": "freedom", "settings": dialer_settings}

    def _download_config(self, download_settings: SubscriptionInboundData, link_format: bool = False) -> dict:
        """Build the xHTTP download stream; URI payloads omit the separate dialer tag."""
        network = download_settings.network
        path = self._client_transport_path(download_settings, network)
        transport = self._apply_transport(network, download_settings, path)
        security, tls = self._client_security(download_settings)
        use_dialer = not link_format and (download_settings.fragment_settings or download_settings.noise_settings)
        stream = self._stream_setting_config(
            network=network, security=security, network_setting=transport, tls_settings=tls,
            sockopt={"dialerProxy": "dsdialer"} if use_dialer else None,
        )
        return self._normalize_and_remove_none_values({
            "address": download_settings.address, "port": self._select_port(download_settings.port), **stream,
        })

    # ========== Protocol Builders (Registry Methods) ==========

    def _build_vmess(self, address: str, inbound: SubscriptionInboundData, settings: dict) -> tuple:
        """Build VMess outbound - returns (main_outbound, extra_outbounds_list)"""
        return self._build_outbound(
            protocol_type="vmess",
            address=address,
            inbound=inbound,
            user_settings={"id": str(settings["id"]), "alterId": 0, "security": "auto"},
        )

    def _build_vless(self, address: str, inbound: SubscriptionInboundData, settings: dict) -> tuple:
        """Build VLESS outbound - returns (main_outbound, extra_outbounds_list)"""
        # Handle vless-route if needed (only affects ID)
        id = str(settings["id"])
        if inbound.vless_route:
            id = self.vless_route(id, inbound.vless_route)

        user_settings = {"id": id, "encryption": inbound.encryption}

        if flow := inbound.inbound_flow:
            user_settings["flow"] = flow

        return self._build_outbound(
            protocol_type="vless",
            address=address,
            inbound=inbound,
            user_settings=user_settings,
        )

    def _build_trojan(self, address: str, inbound: SubscriptionInboundData, settings: dict) -> tuple:
        """Build Trojan outbound - returns (main_outbound, extra_outbounds_list)"""
        user_settings = {"password": settings["password"]}

        return self._build_outbound(
            protocol_type="trojan",
            address=address,
            inbound=inbound,
            user_settings=user_settings,
        )

    def _build_shadowsocks(self, address: str, inbound: SubscriptionInboundData, settings: dict) -> tuple:
        """Build a native Shadowsocks server and optional Xray dialer."""
        method, password = self.detect_shadowsocks_2022(
            inbound.is_2022, inbound.method, settings["method"], getattr(inbound, "password", None), settings["password"],
        )
        server = {"address": address, "port": self._select_port(inbound.port), "password": password, "method": method}
        outbound = {"protocol": "shadowsocks", "tag": "proxy", "settings": {"servers": [server]}}
        return self._apply_optional_dialer(outbound, inbound, network=inbound.network)

    def _build_hysteria(self, address: str, inbound: SubscriptionInboundData, settings: dict) -> tuple:
        """Build Hysteria outbound - returns (main_outbound, extra_outbounds_list)"""
        return self._build_outbound(
            protocol_type="hysteria",
            address=address,
            inbound=inbound,
            user_settings={"auth": str(settings["auth"])},
        )

    def _build_masque(self, address: str, inbound: SubscriptionInboundData, settings: dict) -> dict:
        """Build MASQUE outbound with user credentials and host/inbound DNS.

        Read credentials from a ``masque`` mapping in ``settings`` when present,
        otherwise from ``settings`` itself; ``pass`` takes precedence over
        ``password``. Return ``(main_outbound, extra_outbounds)``. Invalid
        credentials or DNS values raise ``pydantic.ValidationError``; port
        conversion errors from outbound construction also propagate.
        """
        masque_settings = settings.get("masque")
        if not isinstance(masque_settings, dict):
            masque_settings = settings

        masque_data = MasqueProtocolData.model_validate(
            {
                "user": masque_settings.get("user", ""),
                "password": masque_settings.get("pass", masque_settings.get("password", "")),
                "remote_dns": inbound.masque_remote_dns,
            }
        )

        return self._build_outbound(
            protocol_type="masque",
            address=address,
            inbound=inbound,
            user_settings={
                "user": masque_data.user,
                "pass": masque_data.password,
                "remoteDNS": masque_data.remote_dns,
            },
        )

    def _build_wireguard(self, address: str, inbound: SubscriptionInboundData, settings: dict) -> tuple:
        """Build Xray WireGuard only when the stored endpoint and subscriber allocation are complete."""
        if inbound.wireguard_amnezia is not None:
            return {}
        private_key = settings.get("private_key", "")
        peer_ips = list(settings.get("peer_ips") or [])
        if not private_key or not peer_ips or not inbound.wireguard_public_key:
            return {}
        peer = self._xray_wireguard_peer(address, inbound)
        response = {
            "remoteDNS": inbound.wireguard_dns, "secretKey": private_key, "address": peer_ips,
            "peers": [peer], "mtu": inbound.wireguard_mtu,
            "reserved": self._parse_wireguard_reserved(inbound.wireguard_reserved), "domainStrategy": "ForceIP",
        }
        return self._apply_optional_dialer({"protocol": "wireguard", "tag": "proxy", "settings": response}, inbound)

    def _xray_wireguard_peer(self, address: str, inbound: SubscriptionInboundData) -> dict:
        return self._normalize_and_remove_none_values({
            "endpoint": f"{address}:{self._select_port(inbound.port)}",
            "publicKey": inbound.wireguard_public_key,
            "allowedIPs": inbound.wireguard_allowed_ips or ["0.0.0.0/0", "::/0"],
            "keepAlive": inbound.wireguard_keepalive, "preSharedKey": inbound.wireguard_pre_shared_key or None,
        })

    def _apply_optional_dialer(
        self, outbound: dict, inbound: SubscriptionInboundData, *, network: str | None = None,
    ) -> tuple[dict, list[dict]]:
        dialers, sockopt = self._client_dialers(inbound)
        if sockopt or inbound.finalmask:
            outbound["streamSettings"] = self._stream_setting_config(
                network=network, sockopt=sockopt, finalmask=inbound.finalmask,
            )
        return self._normalize_and_remove_none_values(outbound), dialers

    def _build_outbound(
        self, protocol_type: str, address: str, inbound: SubscriptionInboundData, user_settings: dict,
    ) -> tuple[dict, list[dict]]:
        """Build a proxy outbound and optional fragment/noise dialers."""
        network = "masque" if protocol_type == "masque" else inbound.network
        path = self._client_transport_path(inbound, network)
        outbound = {
            "protocol": protocol_type, "tag": "proxy",
            "settings": self._proxy_server_settings(protocol_type, address, inbound.port, user_settings),
        }
        transport = self._client_transport_settings(protocol_type, network, path, inbound, user_settings)
        security = self._client_security(inbound)
        dialers, sockopt = self._client_dialers(inbound)
        outbound["streamSettings"] = self._client_stream_settings(
            protocol_type, network, transport, inbound, sockopt, security,
        )
        self._add_client_mux(outbound, inbound, protocol_type)
        return self._normalize_and_remove_none_values(outbound), dialers

    def _proxy_server_settings(self, protocol: str, address: str, port, user: dict) -> dict:
        if protocol not in ("vmess", "vless", "trojan", "shadowsocks", "hysteria", "masque"):
            raise ValueError(f"Unsupported Xray outbound protocol: {protocol}")
        endpoint = {"address": address, "port": self._select_port(port)}
        if protocol in ("vmess", "vless"):
            return {"vnext": [{**endpoint, "users": [user]}]}
        if protocol in ("trojan", "shadowsocks"):
            return {"servers": [{**endpoint, **user}]}
        if protocol == "hysteria":
            return {"version": 2, **endpoint}
        return {**endpoint, "remoteDNS": user.get("remoteDNS")}

    def _client_transport_path(self, inbound: SubscriptionInboundData, network: str) -> str:
        path = inbound.transport_config.path
        if network not in ("grpc", "gun"):
            return path
        return self.get_grpc_multi(path) if getattr(inbound.transport_config, "multi_mode", False) else self.get_grpc_gun(path)

    def _client_transport_settings(
        self, protocol: str, network: str, path: str, inbound: SubscriptionInboundData, user: dict,
    ):
        if network == "hysteria":
            fields = {"hysteria": "auth", "vmess": "id", "vless": "id", "trojan": "password", "shadowsocks": "password"}
            return {"version": 2, "auth": user.get(fields[protocol], "") if protocol in fields else ""}
        transport = self._apply_transport(network, inbound, path)
        if protocol == "masque" and isinstance(transport, dict):
            transport.update({"user": user.get("user"), "pass": user.get("pass")})
        return transport

    def _client_dialers(self, inbound: SubscriptionInboundData) -> tuple[list[dict], dict | None]:
        if not (inbound.fragment_settings or inbound.noise_settings):
            return [], None
        dialer = self.make_dialer_outbound(inbound.fragment_settings, inbound.noise_settings, "dialer")
        return ([dialer], {"dialerProxy": "dialer"}) if dialer else ([], None)

    def _client_security(self, inbound: SubscriptionInboundData):
        tls = inbound.tls_config.tls
        security = None if tls == "none" else tls
        return security, self._apply_tls(inbound.tls_config, security) if security else None

    def _client_stream_settings(
        self, protocol: str, network: str, transport, inbound: SubscriptionInboundData, sockopt, client_security,
    ):
        security, tls_settings = client_security
        masque = protocol == "masque"
        stream = self._stream_setting_config(
            network=None if masque else network, security=security,
            network_setting=None if masque else transport, tls_settings=tls_settings,
            sockopt=sockopt, finalmask=inbound.finalmask,
        )
        if masque:
            stream["method"] = "masque"
            stream["masqueSettings"] = transport
        return stream

    def _add_client_mux(self, outbound: dict, inbound: SubscriptionInboundData, protocol: str) -> None:
        if protocol == "masque" or not inbound.mux_settings:
            return
        if (mux := inbound.mux_settings.get("xray")) and mux.get("enabled"):
            outbound["mux"] = self._normalize_and_remove_none_values(mux)

    @staticmethod
    def _stream_setting_config(
        network=None, security=None, network_setting=None, tls_settings=None, sockopt=None, finalmask=None
    ) -> dict:
        """Build stream settings"""
        stream_settings = {"network": network}

        if security and security != "none":
            stream_settings["security"] = security
            stream_settings[f"{security}Settings"] = tls_settings

        if network and network_setting:
            stream_settings[f"{network}Settings"] = network_setting

        if sockopt:
            stream_settings["sockopt"] = sockopt

        if finalmask is not None:
            if isinstance(finalmask, BaseModel):
                finalmask = finalmask.model_dump(exclude_none=True, by_alias=True, mode="json")
            try:
                finalmask = FinalMask.model_validate(finalmask)
            except TypeError, ValueError:
                pass
            if isinstance(finalmask, (FinalMask, dict)):
                stream_settings["finalmask"] = dump_final_mask_for_xray(finalmask)
            else:
                stream_settings["finalmask"] = finalmask

        return stream_settings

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
