from __future__ import annotations

import base64
import json
from copy import deepcopy
from pathlib import PosixPath

import commentjson

from app.core_runtime.adapters.keypair import get_wireguard_public_key, get_x25519_public_key
from app.core_runtime.domain.credentials import validate_mldsa65_seed, validate_mldsa65_verify, validate_wireguard_key
from app.core_runtime.domain.protocol import ProxyProtocol
from app.core_runtime.domain.wireguard import xray_wireguard_allocatable_addresses
from app.models.core import CoreType
from app.tls_material.adapters.pems import get_cert_SANs


def _protocols_from_inbounds_by_tag(inbounds_by_tag: dict[str, dict]) -> frozenset[ProxyProtocol]:
    return frozenset(
        protocol
        for inbound in inbounds_by_tag.values()
        if (protocol := ProxyProtocol.from_value(inbound["protocol"])) is not None
    )


_XHTTP_FIELDS = {
    "no_grpc_header": "noGRPCHeader",
    "sc_max_each_post_bytes": "scMaxEachPostBytes",
    "sc_min_posts_interval_ms": "scMinPostsIntervalMs",
    "x_padding_bytes": "xPaddingBytes",
    "x_padding_obfs_mode": "xPaddingObfsMode",
    "x_padding_key": "xPaddingKey",
    "x_padding_header": "xPaddingHeader",
    "x_padding_placement": "xPaddingPlacement",
    "x_padding_method": "xPaddingMethod",
    "uplink_http_method": "uplinkHTTPMethod",
}
_XHTTP_SESSION_FIELDS = {
    "session_id_table": "sessionIDTable",
    "session_id_length": "sessionIDLength",
    "seq_placement": "seqPlacement",
    "seq_key": "seqKey",
    "uplink_data_placement": "uplinkDataPlacement",
    "uplink_data_key": "uplinkDataKey",
    "uplink_chunk_size": "uplinkChunkSize",
    "xmux": "xmux",
    "download_settings": "downloadSettings",
}


class XRayConfig(dict):
    def __init__(
        self,
        config: dict | str | PosixPath | None = None,
        exclude_inbound_tags: set[str] | None = None,
        fallbacks_inbound_tags: set[str] | None = None,
        skip_validation: bool = False,
    ):
        """Initialize the XRay config."""
        if config is None:
            config = {}
        if isinstance(config, str):
            # considering string as json
            config = commentjson.loads(config)

        if isinstance(config, dict):
            config = deepcopy(config)

        super().__init__(config)

        self._initialize_metadata(exclude_inbound_tags, fallbacks_inbound_tags)
        self.network_handlers = self._network_handlers()
        self._collect_fallback_inbounds(self.fallbacks_inbound_tags)

        if skip_validation:
            return

        self._validate()
        self._resolve_inbounds()

    def _initialize_metadata(self, exclude_inbound_tags, fallbacks_inbound_tags) -> None:
        if exclude_inbound_tags is None:
            exclude_inbound_tags = set()
        if fallbacks_inbound_tags is None:
            fallbacks_inbound_tags = set()

        self._type = CoreType.xray
        exclude_inbound_tags.update(fallbacks_inbound_tags)
        self.exclude_inbound_tags = exclude_inbound_tags
        self.fallbacks_inbound_tags = set(fallbacks_inbound_tags)

        self._inbounds = []
        self._inbounds_by_tag = {}
        self._fallbacks_inbound = []
        self._processed_tls_sans: dict[int, list[str]] = {}
        self._protocols: frozenset[ProxyProtocol] = frozenset()

    def _network_handlers(self) -> dict:
        return {
            "tcp": self._handle_tcp_raw_settings,
            "raw": self._handle_tcp_raw_settings,
            "ws": self._handle_ws_settings,
            "grpc": self._handle_grpc_settings,
            "gun": self._handle_grpc_settings,
            "quic": self._handle_quic_settings,
            "httpupgrade": self._handle_httpupgrade_settings,
            "splithttp": self._handle_xhttp_settings,
            "xhttp": self._handle_xhttp_settings,
            "xdrive": self._handle_xdrive_settings,
            "kcp": self._handle_kcp_settings,
            "http": self._handle_http_settings,
            "h2": self._handle_http_settings,
            "h3": self._handle_http_settings,
            "masque": self._handle_masque_settings,
        }

    def _collect_fallback_inbounds(self, explicit_fallback_tags: set[str]):
        """Collect fallback parent inbounds.

        Supports manual fallback tag selection while also auto-detecting any
        inbound that defines `settings.fallbacks`.
        """
        fallback_tags = set(explicit_fallback_tags or set())
        for inbound in self.get("inbounds", []):
            if inbound.get("settings", {}).get("fallbacks", []):
                fallback_tags.add(inbound.get("tag", ""))

        for tag in fallback_tags:
            if not tag:
                continue
            inbound = self.get_inbound(tag)
            if inbound:
                self._fallbacks_inbound.append(inbound)

    def _validate(self):
        """Validate the config."""
        if not self.get("inbounds"):
            raise ValueError("config doesn't have inbounds")

        if not self.get("outbounds"):
            raise ValueError("config doesn't have outbounds")

        for inbound in self["inbounds"]:
            if not inbound.get("tag"):
                raise ValueError("all inbounds must have a unique tag")
            if "," in inbound.get("tag"):
                raise ValueError("character «,» is not allowed in inbound tag")
            if "<=>" in inbound.get("tag"):
                raise ValueError("character «<=>» is not allowed in inbound tag")
        for outbound in self["outbounds"]:
            if not outbound.get("tag"):
                raise ValueError("all outbounds must have a unique tag")

    def _find_fallback_inbound(self, inbound: dict) -> list:
        """Find fallback inbounds for an inbound."""
        fallback_inbounds = []
        for fallback in self._fallbacks_inbound:
            for fallback_settings in fallback.get("settings", {}).get("fallbacks", []):
                if fallback_settings.get("dest", "") == inbound.get("listen") or fallback_settings.get(
                    "dest", ""
                ) == inbound.get("port", 0):
                    fallback_inbounds.append(fallback)
        return fallback_inbounds

    def _create_base_settings(self, inbound: dict) -> dict:
        """Create base settings for an inbound."""
        settings = {
            "tag": inbound["tag"],
            "protocol": inbound["protocol"],
            "port": None,
            "network": "tcp",
            "tls": "none",
            "sni": [],
            "host": [],
            "path": "",
            "header_type": "",
            "is_fallback": False,
            "fallbacks": [],
            "finalmask": None,
        }
        return settings

    @staticmethod
    def _is_unix_socket(inbound: dict) -> bool:
        """Return True if the inbound listens on a Unix domain socket instead of a TCP/UDP port."""
        listen = inbound.get("listen", "")
        return isinstance(listen, str) and (listen.startswith(("/", "@")))

    def _handle_port_settings(self, inbound: dict, settings: dict):
        """Handle port settings for an inbound."""
        port_found = True
        try:
            settings["port"] = inbound["port"]
        except KeyError:
            port_found = False

        is_unix_socket = self._is_unix_socket(inbound)

        if self._fallbacks_inbound and "<=>" not in inbound["tag"]:
            if inbound.get("settings", {}).get("fallbacks", []):
                if not port_found and not is_unix_socket:
                    raise ValueError(f"{settings['tag']} inbound doesn't have port")
                return
            fallbacks = self._find_fallback_inbound(inbound)
            if fallbacks:
                settings["is_fallback"] = True
                settings["fallbacks"] = fallbacks
                return

        if not port_found and not is_unix_socket:
            raise ValueError(f"{settings['tag']} inbound doesn't have port")

    def _handle_tls_settings(self, tls_settings: dict, settings: dict, inbound_tag: str):
        """Handle TLS security settings."""
        settings["tls"] = "tls"
        settings["pinnedPeerCertSha256"] = tls_settings.get("pinnedPeerCertSha256", "")
        settings["fp"] = tls_settings.get("fingerprint", "chrome")
        if sni := tls_settings.get("serverName"):
            settings["sni"].append(str(sni))
        # The same real tlsSettings object can arrive from several passes (the parent and its fallback children).
        # Do not read the files again: reuse the SANs collected on the first pass.
        cache_key = id(tls_settings)
        if cache_key in self._processed_tls_sans:
            settings["sni"].extend(self._processed_tls_sans[cache_key])
            return tls_settings
        processed_sans: list[str] = []
        for certificate in tls_settings.get("certificates", []):
            serve_on_node = certificate.pop("serveOnNode", False)
            if serve_on_node:
                # prevent error on parse by xray core
                continue
            sans = self._certificate_sans(certificate, inbound_tag)
            settings["sni"].extend(sans)
            processed_sans.extend(sans)

        self._processed_tls_sans[cache_key] = processed_sans
        return tls_settings

    def _certificate_sans(self, certificate: dict, inbound_tag: str) -> list[str]:
        if certificate.get("certificateFile"):
            with open(certificate["certificateFile"], "rb") as file:
                cert = file.read()
            sans = get_cert_SANs(cert)
            self._inline_tls_certificate(certificate, cert, inbound_tag)
            return sans
        cert = certificate.get("certificate")
        if not cert:
            return []
        if isinstance(cert, list):
            cert = "\n".join(cert)
        if isinstance(cert, str):
            cert = cert.encode()
        return get_cert_SANs(cert)

    @staticmethod
    def _inline_tls_certificate(certificate: dict, cert: bytes, inbound_tag: str) -> None:
        if not certificate.get("keyFile"):
            raise ValueError(f"{inbound_tag} inbound doesn't keyFile in tlsSettings")
        with open(certificate["keyFile"], "rb") as file:
            key = file.read()
        certificate["certificate"] = [line.decode() for line in cert.splitlines()]
        certificate["key"] = [line.decode() for line in key.splitlines()]
        del certificate["certificateFile"]
        del certificate["keyFile"]

    def _handle_reality_settings(self, tls_settings: dict, settings: dict, inbound_tag: str):
        """Handle Reality security settings."""
        settings["fp"] = tls_settings.get("fingerprint", "chrome")
        settings["tls"] = "reality"
        settings["sni"] = [str(sni) for sni in (tls_settings.get("serverNames") or [])]

        pvk = tls_settings.get("privateKey")
        if not pvk and not tls_settings.get("waylanePresetId"):
            raise ValueError(f"You need to provide privateKey in realitySettings of {inbound_tag}")

        # Managed REALITY presets expose only public metadata to the core
        # manager and subscriptions. Private key material is injected only
        # when the final config is sent to a node.
        settings["pbk"] = get_x25519_public_key(pvk) if pvk else tls_settings.get("publicKey")
        if not settings.get("pbk"):
            raise ValueError(f"You need to provide publicKey in realitySettings of {inbound_tag}")

        try:
            settings["sids"] = tls_settings.get("shortIds")
            settings["sids"][0]  # check if there is any shortIds
        except (IndexError, TypeError):
            raise ValueError(f"You need to define at least one shortID in realitySettings of {inbound_tag}")
        try:
            settings["spx"] = tls_settings.get("spiderX")
        except Exception:
            settings["spx"] = ""

        settings["mldsa65Verify"] = self._reality_mldsa_verifier(tls_settings, inbound_tag)

    @staticmethod
    def _reality_mldsa_verifier(tls_settings: dict, inbound_tag: str):
        seed = tls_settings.get("mldsa65Seed")
        verifier = tls_settings.get("mldsa65Verify")
        has_seed = isinstance(seed, str) and bool(seed.strip())
        has_verifier = isinstance(verifier, str) and bool(verifier.strip())
        if has_verifier and not has_seed and not tls_settings.get("waylanePresetId"):
            raise ValueError(
                f"mldsa65Verify is set without mldsa65Seed in realitySettings of {inbound_tag}. "
                "Set both (matching pair) or clear both."
            )
        if has_seed:
            validate_mldsa65_seed(seed)
        return validate_mldsa65_verify(verifier) if has_verifier else None

    def _handle_network_settings(self, net: str, net_settings: dict, settings: dict, inbound_tag: str):
        """Handle network-specific settings."""
        handler = self.network_handlers.get(net, self._handle_default_network_settings)
        handler(net_settings, settings, inbound_tag)

    def _handle_tcp_raw_settings(self, net_settings: dict, settings: dict, inbound_tag: str):
        """Handle TCP and RAW network settings."""
        header = net_settings.get("header", {})
        request = header.get("request", {})
        path = request.get("path")
        host = request.get("headers", {}).get("Host")

        settings["header_type"] = header.get("type", "none")

        if isinstance(path, str) or isinstance(host, str):
            raise TypeError(
                f"Settings of {inbound_tag} for path and host must be list, not str\n"
                "https://xtls.github.io/config/transports/tcp.html#httpheaderobject"
            )

        if path and isinstance(path, list):
            settings["path"] = path[0]

        if host and isinstance(host, list):
            settings["host"] = host

    def _handle_ws_settings(self, net_settings: dict, settings: dict, inbound_tag: str = ""):
        """Handle WebSocket network settings."""
        path = net_settings.get("path", "")
        host = net_settings.get("host", "") or net_settings.get("headers", {}).get("Host")

        settings["header_type"] = ""

        if isinstance(path, list) or isinstance(host, list):
            raise TypeError(
                "Settings for path and host must be str, not list\n"
                "https://xtls.github.io/config/transports/websocket.html#websocketobject"
            )

        if isinstance(path, str):
            settings["path"] = path

        if isinstance(host, str):
            settings["host"] = [host]

    def _handle_grpc_settings(self, net_settings: dict, settings: dict, inbound_tag: str = ""):
        """Handle gRPC network settings."""
        settings["header_type"] = ""
        settings["path"] = net_settings.get("serviceName", "")
        host = net_settings.get("authority", "")
        settings["host"] = [host]

    def _handle_quic_settings(self, net_settings: dict, settings: dict, inbound_tag: str = ""):
        """Handle QUIC network settings."""
        settings["header_type"] = net_settings.get("header", {}).get("type", "")
        settings["path"] = net_settings.get("key", "")
        settings["host"] = [net_settings.get("security", "")]

    def _handle_httpupgrade_settings(self, net_settings: dict, settings: dict, inbound_tag: str = ""):
        """Handle HTTP Upgrade network settings."""
        settings["path"] = net_settings.get("path", "")
        host = net_settings.get("host", "")
        settings["host"] = [host]

    def _handle_xhttp_settings(self, net_settings: dict, settings: dict, inbound_tag: str = ""):
        """Handle XHTTP network settings."""
        extra = net_settings.get("extra")
        get_xhttp_value = (extra if isinstance(extra, dict) else net_settings).get
        settings["path"] = net_settings.get("path", "")
        host = net_settings.get("host", "")
        settings["host"] = [host]
        settings["mode"] = net_settings.get("mode", "auto")
        settings.update({name: get_xhttp_value(field) for name, field in _XHTTP_FIELDS.items()})
        session_id_placement = get_xhttp_value("sessionIDPlacement")
        settings["session_placement"] = (
            session_id_placement if session_id_placement else get_xhttp_value("sessionPlacement")
        )
        session_id_key = get_xhttp_value("sessionIDKey")
        settings["session_key"] = session_id_key if session_id_key else get_xhttp_value("sessionKey")
        settings.update({name: get_xhttp_value(field) for name, field in _XHTTP_SESSION_FIELDS.items()})
        headers = get_xhttp_value("headers")
        if isinstance(headers, dict):
            settings["http_headers"] = {k: v for k, v in headers.items() if isinstance(k, str) and isinstance(v, str)}

    def _handle_kcp_settings(self, net_settings: dict, settings: dict, inbound_tag: str = ""):
        """Handle KCP network settings."""
        settings["mtu"] = net_settings.get("mtu")
        settings["tti"] = net_settings.get("tti")
        settings["uplink_capacity"] = net_settings.get("uplinkCapacity")
        settings["downlink_capacity"] = net_settings.get("downlinkCapacity")
        settings["congestion"] = net_settings.get("congestion")
        settings["read_buffer_size"] = net_settings.get("readBufferSize")
        settings["write_buffer_size"] = net_settings.get("writeBufferSize")

    def _handle_http_settings(self, net_settings: dict, settings: dict, inbound_tag: str = ""):
        """Handle HTTP network settings."""
        settings["host"] = net_settings.get("host") or net_settings.get("Host", "")
        settings["path"] = net_settings.get("path", "")

    def _handle_masque_settings(self, net_settings: dict, settings: dict, inbound_tag: str = ""):
        """Copy MASQUE path, host, and headers into the supplied metadata.

        Wrap a nonempty host string in a list. Copy headers only when they are
        a dictionary, retaining only entries whose keys and values are strings.
        """
        settings["path"] = net_settings.get("path", "")
        host = net_settings.get("host", "")
        settings["host"] = [host] if isinstance(host, str) and host else host
        headers = net_settings.get("headers")
        if isinstance(headers, dict):
            settings["http_headers"] = {
                key: value for key, value in headers.items() if isinstance(key, str) and isinstance(value, str)
            }

    def _handle_default_network_settings(self, net_settings: dict, settings: dict, inbound_tag: str = ""):
        """Handle default network settings."""
        settings["path"] = net_settings.get("path", "")
        host = net_settings.get("host", {}) or net_settings.get("Host", {})
        if host and isinstance(host, str):
            settings["host"] = host
        elif host and isinstance(host, list):
            settings["host"] = host[0]

    def _handle_xdrive_settings(self, net_settings: dict, settings: dict, inbound_tag: str = ""):
        """Normalize XDrive settings for the subscription model."""
        settings["xdrive_remote_folder"] = net_settings.get("remoteFolder")
        settings["xdrive_service"] = net_settings.get("service")
        settings["xdrive_secrets"] = net_settings.get("secrets")
        settings["xdrive_segment_bytes"] = net_settings.get("segmentBytes")
        settings["xdrive_flush_interval_ms"] = net_settings.get("flushIntervalMs")
        settings["xdrive_poll_interval_ms"] = net_settings.get("pollIntervalMs")
        settings["xdrive_max_poll_interval_ms"] = net_settings.get("maxPollIntervalMs")
        settings["xdrive_session_ttl_seconds"] = net_settings.get("sessionTtlSeconds")
        settings["xdrive_concurrency"] = net_settings.get("concurrency")
        settings["xdrive_eager_window_ms"] = net_settings.get("eagerWindowMs")
        settings["xdrive_hole_timeout_ms"] = net_settings.get("holeTimeoutMs")
        settings["xdrive_template"] = net_settings.get("template")

    @staticmethod
    def _hysteria_finalmask_from_stream(stream: dict, net_settings: dict) -> dict | None:
        """Normalize Hysteria Salamander masks into finalmask for client generation."""
        finalmask = stream.get("finalmask") or stream.get("finalMask")
        if isinstance(finalmask, dict):
            finalmask = deepcopy(finalmask)
        else:
            finalmask = {}

        udpmasks = None
        if isinstance(net_settings, dict):
            udpmasks = net_settings.get("udpmasks")
        if not isinstance(udpmasks, list):
            udpmasks = stream.get("udpmasks")

        if isinstance(udpmasks, list) and udpmasks and not finalmask.get("udp"):
            finalmask["udp"] = deepcopy(udpmasks)

        return finalmask or None

    def _handle_shadowsocks_settings(self, inbound_settings: dict, settings: dict):
        """Handle shadowsocks special settings."""
        settings["method"] = inbound_settings.get("method", "")
        if settings["method"] == "2022-blake3-chacha20-poly1305":
            raise ValueError("only 2022-blake3-aes-*-gcm methods are supported")
        if settings["method"].startswith("2022-blake3"):
            settings["is_2022"] = True
            password = inbound_settings.get("password", "")

            # Validate if password is a valid base64 string
            try:
                base64.b64decode(password, validate=True)
                settings["password"] = password
            except Exception:
                raise ValueError("Shadowsocks password must be a valid base64 string")
        else:
            settings["is_2022"] = False
        settings["header_type"] = "none"

    def _resolve_inbounds(self):
        """Resolve all inbounds and their settings."""
        for inbound in self["inbounds"]:
            self._read_inbound(inbound)
        self._protocols = _protocols_from_inbounds_by_tag(self._inbounds_by_tag)

    def _read_wireguard_inbound(self, inbound: dict) -> dict | None:
        """Expose Xray's peer-based inbound using the shared subscription metadata."""
        tag = inbound["tag"]
        config = inbound.get("settings") or {}

        allocatable_addresses = xray_wireguard_allocatable_addresses(tag, config.get("address"))
        if not allocatable_addresses:
            return None

        secret = self._wireguard_secret(config, tag)
        port = self._wireguard_port(inbound, tag)
        mtu, reserved = self._wireguard_options(config, tag)
        return self._wireguard_projection(inbound, allocatable_addresses, secret, port, mtu, reserved)

    def _wireguard_projection(self, inbound: dict, allocatable_addresses, secret, port, mtu, reserved) -> dict:
        stream = inbound.get("streamSettings") or {}
        return {
            **self._create_base_settings(inbound),
            "network": "udp",
            "port": port,
            "listen_port": port,
            "address": allocatable_addresses,
            "private_key": secret,
            "public_key": get_wireguard_public_key(secret),
            "pre_shared_key": "",
            "mtu": mtu,
            "reserved": ",".join(map(str, reserved)) if reserved else None,
            "finalmask": deepcopy(stream.get("finalmask") or stream.get("finalMask")),
        }

    @staticmethod
    def _wireguard_secret(config: dict, tag: str) -> str:
        secret = config.get("secretKey", "")
        if not isinstance(secret, str):
            raise TypeError(f"{tag} WireGuard secretKey must be a string")
        # Xray accepts hexadecimal and standard/URL-safe base64 keys. Keep the
        # original config intact; subscriptions use standard padded base64.
        try:
            if len(secret) == 64:
                secret = base64.b64encode(bytes.fromhex(secret)).decode("ascii")
            secret = validate_wireguard_key(secret.replace("-", "+").replace("_", "/"), "secretKey")
        except ValueError as exc:
            raise ValueError(f"{tag} WireGuard has an invalid secretKey") from exc
        return secret

    @staticmethod
    def _wireguard_port(inbound: dict, tag: str) -> int:
        port = inbound.get("port")
        if isinstance(port, str) and port.isascii() and port.isdecimal():
            port = int(port)
        if isinstance(port, bool) or not isinstance(port, int) or not 1 <= port <= 65535:
            raise ValueError(f"{tag} WireGuard inbound needs a single port between 1 and 65535")
        return port

    @staticmethod
    def _wireguard_options(config: dict, tag: str):
        mtu = config.get("mtu")
        if mtu is None:
            mtu = 1420
        elif type(mtu) is not int or not 576 <= mtu <= 9000:
            raise ValueError(f"{tag} WireGuard mtu must be an integer between 576 and 9000")

        reserved = config.get("reserved")
        if isinstance(reserved, str):
            try:
                reserved = list(base64.b64decode(reserved, validate=True))
            except ValueError as exc:
                raise ValueError(f"{tag} WireGuard reserved must be empty or three bytes") from exc
        if reserved is not None and (
            not isinstance(reserved, list)
            or len(reserved) not in (0, 3)
            or any(type(value) is not int or not 0 <= value <= 255 for value in reserved)
        ):
            raise ValueError(f"{tag} WireGuard reserved must be empty or three bytes")
        return mtu, reserved

    def _read_inbound(self, inbound: dict):
        """Register supported inbound metadata and normalize the inbound in place.

        Ignore excluded tags, unsupported protocols, and unmanaged WireGuard
        inbounds. MASQUE preserves its users without adding a clients list;
        its nonempty DNS settings take precedence over DNS in ``masqueSettings``.
        For MASQUE inbounds, a ``masqueSettings`` mapping selects the MASQUE
        transport regardless of the stream's method or network. Fallback
        inbounds are also registered.

        Raises:
            KeyError: The inbound has no protocol or tag.
            ValueError: Required settings are missing or protocol, key, or
                certificate validation fails.
            TypeError: Transport or WireGuard settings have invalid types.
            OSError: A TLS certificate or key file cannot be read.
        """
        protocol = inbound["protocol"]
        if protocol not in ("vmess", "vless", "trojan", "shadowsocks", "hysteria", "masque", "wireguard"):
            return
        tag = inbound["tag"]
        if tag in self.exclude_inbound_tags:
            return
        if protocol == "wireguard":
            self._register_wireguard(inbound)
            return
        if not inbound.get("settings"):
            inbound["settings"] = {}
        # MASQUE uses settings.users rather than settings.clients.
        if protocol != "masque" and not inbound["settings"].get("clients"):
            inbound["settings"]["clients"] = []
        settings = self._create_base_settings(inbound)
        self._handle_port_settings(inbound, settings)
        self._read_protocol_settings(inbound, protocol, settings)
        if stream := inbound.get("streamSettings"):
            self._read_stream(inbound, stream, protocol, settings)
        self._remember_inbound(tag, settings)

    def _remember_inbound(self, tag: str, settings: dict) -> None:
        if tag not in self._inbounds:
            self._inbounds.append(tag)
            self._inbounds_by_tag[tag] = settings

    def _register_wireguard(self, inbound: dict) -> None:
        if "address" not in (inbound.get("settings") or {}):
            return
        settings = self._read_wireguard_inbound(inbound)
        if settings is not None:
            self._inbounds.append(inbound["tag"])
            self._inbounds_by_tag[inbound["tag"]] = settings

    def _read_protocol_settings(self, inbound: dict, protocol: str, settings: dict) -> None:
        original = inbound["settings"]
        if protocol == "vless":
            settings["flow"] = original.get("flow", "")
            decryption = original.get("decryption", "none")
            encryption = original.get("encryption", "none")
            if decryption != "none" and encryption in ("", "none", None):
                raise ValueError(f"'encryption' key must be provided in {inbound['tag']} inbound")
            settings["encryption"] = encryption
        elif protocol == "shadowsocks":
            self._handle_shadowsocks_settings(original, settings)
        elif protocol == "masque":
            settings["remote_dns"] = original.get("remoteDNS") or original.get("remote_dns")

    def _read_stream(self, inbound: dict, stream: dict, protocol: str, settings: dict) -> None:
        net, net_settings = self._select_stream_network(stream, protocol, settings)
        security = stream.get("security")
        tls_settings = stream.get(f"{security}Settings")
        if protocol == "hysteria" and security != "tls":
            raise ValueError(f"{inbound['tag']} hysteria inbound requires TLS")
        if settings["is_fallback"] is True:
            self._read_fallback_children(inbound, settings["fallbacks"])
        settings["network"] = net
        if security == "tls":
            stream["tlsSettings"] = self._handle_tls_settings(tls_settings, settings, inbound["tag"])
        elif security == "reality":
            self._handle_reality_settings(tls_settings, settings, inbound["tag"])
        self._handle_network_settings(net, net_settings, settings, inbound["tag"])
        finalmask = stream.get("finalmask") or stream.get("finalMask")
        if net == "hysteria":
            finalmask = self._hysteria_finalmask_from_stream(stream, net_settings)
        if finalmask is not None:
            settings["finalmask"] = finalmask

    @staticmethod
    def _select_stream_network(stream: dict, protocol: str, settings: dict) -> tuple[str, dict]:
        net = stream.get("method") or stream.get("network", "tcp")
        net_settings = stream.get(f"{net}Settings", {})
        # MASQUE's own transport object wins over a declared HTTP/2 or HTTP/3 method.
        if protocol == "masque" and isinstance(stream.get("masqueSettings"), dict):
            net, net_settings = "masque", stream["masqueSettings"]
            if not settings.get("remote_dns"):
                settings["remote_dns"] = net_settings.get("remoteDNS") or net_settings.get("remote_dns")
        return net, net_settings

    def _read_fallback_children(self, inbound: dict, fallbacks: list[dict]) -> None:
        for fallback in fallbacks:
            tag = f"{inbound['tag']}<=>{fallback['tag']}"
            if tag in self._inbounds_by_tag:
                continue
            try:
                port = fallback["port"]
            except KeyError:
                raise ValueError("fallbacks inbound doesn't have port")
            stream = fallback.get("streamSettings", {})
            security = stream.get("security")
            tls_settings = stream.get(f"{security}Settings", {})
            child = self._make_fallback_inbound(deepcopy(inbound), security, tls_settings, tag, port)
            self._read_inbound(child)

    def _make_fallback_inbound(
        self,
        inbound: dict,
        security: str,
        tls_settings: dict,
        inbound_tag: str,
        port: int | str,
    ):
        """Make a fallback inbound."""
        fallback_inbound = {
            **inbound,
            "port": port,
            "tag": inbound_tag,
        }
        fallback_inbound["streamSettings"]["security"] = security
        fallback_inbound["streamSettings"][f"{security}Settings"] = tls_settings
        return fallback_inbound

    def get_inbound(self, tag) -> dict:
        """Get an inbound by tag."""
        for inbound in self["inbounds"]:
            if inbound["tag"] == tag:
                return inbound

    def get_outbound(self, tag) -> dict:
        """Get an outbound by tag."""
        for outbound in self["outbounds"]:
            if outbound["tag"] == tag:
                return outbound

    def to_str(self, **json_kwargs) -> str:
        """Convert the config to a JSON string."""
        return json.dumps(self, **json_kwargs)

    @property
    def inbounds_by_tag(self) -> dict:
        """Get inbounds by tag."""
        return self._inbounds_by_tag

    @property
    def inbounds(self) -> list[str]:
        """Get inbounds by tag."""
        return self._inbounds

    @property
    def protocols(self) -> frozenset[ProxyProtocol]:
        return self._protocols

    @property
    def type(self) -> str:
        return self._type

    def to_json(self) -> dict:
        """Convert the config to a JSON-serializable dictionary."""
        return {
            "type": self.type,
            "config": dict(self),
            "exclude_inbound_tags": list(self.exclude_inbound_tags),
            "fallbacks_inbound_tags": list(self.fallbacks_inbound_tags),
            "inbounds": self.inbounds,
            "inbounds_by_tag": self.inbounds_by_tag,
        }

    @classmethod
    def from_json(cls, data: dict) -> XRayConfig:
        """Reconstruct the config from a dictionary."""
        fallback_tags = data.get("fallbacks_inbound_tags")
        if fallback_tags is None:
            fallback_tags = []

        instance = cls(
            config=data.get("config", {}),
            exclude_inbound_tags=set(data.get("exclude_inbound_tags", [])),
            fallbacks_inbound_tags=set(fallback_tags),
            skip_validation=True,
        )
        if "inbounds" in data:
            instance._inbounds = data["inbounds"]
        if "inbounds_by_tag" in data:
            instance._inbounds_by_tag = data["inbounds_by_tag"]
        instance._protocols = _protocols_from_inbounds_by_tag(instance._inbounds_by_tag)
        return instance

    def copy(self):
        """Copy the config."""
        return deepcopy(self)
