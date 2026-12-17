"""Existing read-only TLS compatibility diagnostics for the operator panel."""

import asyncio
import ipaddress
import os
import select
import socket
import ssl
import struct
import time
import weakref
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

from cryptography import x509
from cryptography.hazmat.primitives.asymmetric import x25519 as _x25519
from cryptography.x509.oid import ExtensionOID, NameOID

from app.observability.adapters.logging import get_logger
from app.reality_diagnostics.domain import suitability

logger = get_logger("reality-scan")

DEFAULT_PORT = 443
DEFAULT_TIMEOUT = 10.0
MIN_TIMEOUT = 1.0
MAX_TIMEOUT = 20.0
DNS_TIMEOUT = 5.0
MAX_CONCURRENT_SCANS = 4

_scan_semaphores: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore] = weakref.WeakKeyDictionary()

_scan_executor: ThreadPoolExecutor | None = None


def _get_scan_semaphore() -> asyncio.Semaphore:
    loop = asyncio.get_running_loop()
    sem = _scan_semaphores.get(loop)
    if sem is None:
        sem = asyncio.Semaphore(MAX_CONCURRENT_SCANS)
        _scan_semaphores[loop] = sem
    return sem


def _get_scan_executor() -> ThreadPoolExecutor:
    global _scan_executor
    if _scan_executor is None:
        _scan_executor = ThreadPoolExecutor(max_workers=MAX_CONCURRENT_SCANS + 2, thread_name_prefix="reality-scan")
    return _scan_executor


GROUP_X25519 = 0x001D
GROUP_X25519MLKEM768 = 0x11EC
GROUP_X25519KYBER768DRAFT00 = 0x6399
GROUP_NAMES: dict[int, str] = {
    0x0017: "secp256r1",
    0x0018: "secp384r1",
    0x0019: "secp521r1",
    0x001D: "X25519",
    0x001E: "x448",
    0x11EC: "X25519MLKEM768",
    0x6399: "X25519Kyber768Draft00",
}
_POST_QUANTUM_GROUPS = {GROUP_X25519MLKEM768, GROUP_X25519KYBER768DRAFT00}
_X25519_GROUPS = {GROUP_X25519, GROUP_X25519MLKEM768}

_HELLO_RETRY_REQUEST_RANDOM = bytes.fromhex("cf21ad74e59a6111be1d8c021e65b891c2a211167abb8c5e079e09e2c8a8339c")


class RealityScanError(ValueError):
    pass


def _has_control_chars(value: str) -> bool:
    return any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value)


def _host_and_port(value: str) -> tuple[str, int]:
    if value.startswith("["):
        close = value.find("]")
        if close == -1:
            raise RealityScanError("Invalid IPv6 target: missing closing bracket.")
        rest = value[close + 1 :]
        port = _parse_port(rest[1:]) if rest.startswith(":") else DEFAULT_PORT
        return value[1:close], port
    if value.count(":") == 1:
        host, port = value.rsplit(":", 1)
        return host, _parse_port(port)
    return value, DEFAULT_PORT


def parse_target(target: str) -> tuple[str, int, str | None]:
    if not target or not target.strip():
        raise RealityScanError("A target host is required.")
    if _has_control_chars(target):
        raise RealityScanError("Target must not contain control characters.")
    value = target.strip()
    if "://" in value:
        value = value.split("://", 1)[1]
    value = value.split("/", 1)[0].strip()
    if not value:
        raise RealityScanError("A target host is required.")
    host, port = _host_and_port(value)
    host = host.strip()
    if not host:
        raise RealityScanError("A target host is required.")
    return host, port, None if _is_ip_literal(host) else host


def _parse_port(port_str: str) -> int:
    port_str = port_str.strip()
    if not port_str:
        return DEFAULT_PORT
    try:
        port = int(port_str)
    except ValueError:
        raise RealityScanError(f"Invalid port: {port_str!r}")
    if not (1 <= port <= 65535):
        raise RealityScanError("Port must be between 1 and 65535.")
    return port


def _is_ip_literal(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def _address_is_public(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    return bool(ip_obj.is_global) and not (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    )


def _select_public_ip(host: str, infos: list) -> str:
    candidates = sorted(infos, key=lambda info: 0 if info[0] == socket.AF_INET else 1)
    saw_blocked = False
    for _family, _type, _proto, _canon, sockaddr in candidates:
        ip = sockaddr[0]
        try:
            ip_obj = ipaddress.ip_address(ip)
        except ValueError:
            continue
        if _address_is_public(ip_obj):
            return ip
        saw_blocked = True

    if saw_blocked:
        raise RealityScanError(
            "Target resolves only to private or reserved addresses; only public hosts can be scanned."
        )
    raise RealityScanError(f"Could not resolve host to a usable address: {host}")


def resolve_public_ip(host: str) -> str:
    if _is_ip_literal(host):
        ip_obj = ipaddress.ip_address(host)
        if not _address_is_public(ip_obj):
            raise RealityScanError("Target address is private or reserved; only public hosts can be scanned.")
        return host

    try:
        infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except socket.gaierror:
        raise RealityScanError(f"Could not resolve host: {host}")
    return _select_public_ip(host, infos)


async def _resolve_public_ip_async(host: str, timeout: float) -> str:
    if _is_ip_literal(host):
        return resolve_public_ip(host)

    loop = asyncio.get_running_loop()
    try:
        infos = await asyncio.wait_for(loop.getaddrinfo(host, None, type=socket.SOCK_STREAM), timeout=timeout)
    except TimeoutError:
        raise RealityScanError(f"DNS lookup for {host} timed out.")
    except socket.gaierror:
        raise RealityScanError(f"Could not resolve host: {host}")
    return _select_public_ip(host, infos)


def _clamp_timeout(timeout: float | None) -> float:
    if not timeout or timeout <= 0:
        return DEFAULT_TIMEOUT
    return max(MIN_TIMEOUT, min(MAX_TIMEOUT, float(timeout)))


def _name_common_name(name: x509.Name) -> str | None:
    try:
        attrs = name.get_attributes_for_oid(NameOID.COMMON_NAME)
        if attrs:
            return str(attrs[0].value)
    except Exception:
        pass
    return None


def _name_organization(name: x509.Name) -> str | None:
    try:
        attrs = name.get_attributes_for_oid(NameOID.ORGANIZATION_NAME)
        if attrs:
            return str(attrs[0].value)
    except Exception:
        pass
    return None


def _certificate_expiry(cert: x509.Certificate) -> str | None:
    try:
        return cert.not_valid_after_utc.isoformat()
    except Exception:
        try:
            return cert.not_valid_after.isoformat()
        except Exception:
            return None


def _certificate_dns_names(cert: x509.Certificate) -> list[str]:
    extension = cert.extensions.get_extension_for_oid(ExtensionOID.SUBJECT_ALTERNATIVE_NAME)
    return list(extension.value.get_values_for_type(x509.DNSName))


def _reported_dns_names(cert: x509.Certificate) -> list[str]:
    try:
        names = _certificate_dns_names(cert)
    except x509.ExtensionNotFound:
        return []
    except Exception as exc:
        logger.debug("reality-scan: failed to read SANs: %s", exc)
        return []
    return list(dict.fromkeys(name for name in names if not name.startswith("*.")))


def _parse_certificate(der: bytes | None) -> dict:
    out: dict = {"cert_subject": None, "cert_issuer": None, "not_after": None, "server_names": []}
    if not der:
        return out
    try:
        cert = x509.load_der_x509_certificate(der)
    except Exception as exc:
        logger.debug("reality-scan: failed to parse certificate: %s", exc)
        return out
    out["cert_subject"] = _name_common_name(cert.subject) or (cert.subject.rfc4514_string() or None)
    out["cert_issuer"] = (
        _name_organization(cert.issuer) or _name_common_name(cert.issuer) or (cert.issuer.rfc4514_string() or None)
    )
    out["not_after"] = _certificate_expiry(cert)
    out["server_names"] = _reported_dns_names(cert)
    return out


def _looks_like_hostname(name: str) -> bool:
    if not name or len(name) > 253 or _has_control_chars(name):
        return False
    if any(ch.isspace() for ch in name):
        return False
    labels = name.rstrip(".").split(".")
    if len(labels) < 2:
        return False
    return all(0 < len(label) <= 63 for label in labels)


def _usable_certificate_name(name: str) -> str | None:
    name = name.strip()
    return name if not name.startswith("*.") and _looks_like_hostname(name) else None


def _first_usable_name(der: bytes | None) -> str | None:
    if not der:
        return None
    try:
        cert = x509.load_der_x509_certificate(der)
    except Exception:
        return None
    try:
        names = _certificate_dns_names(cert)
    except Exception:
        names = []
    if not names:
        common_name = _name_common_name(cert.subject)
        return _usable_certificate_name(common_name) if common_name else None
    return next((name for candidate in names if (name := _usable_certificate_name(candidate))), None)


def _wait_io(tls: ssl.SSLSocket, deadline: float, *, want_read: bool) -> bool:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        return False
    if want_read:
        ready, _, _ = select.select([tls], [], [], remaining)
    else:
        _, ready, _ = select.select([], [tls], [], remaining)
    return bool(ready)


def _drive_handshake(tls: ssl.SSLSocket, deadline: float) -> None:
    while True:
        try:
            tls.do_handshake()
            return
        except ssl.SSLWantReadError:
            if not _wait_io(tls, deadline, want_read=True):
                raise TimeoutError("TLS handshake timed out")
        except ssl.SSLWantWriteError:
            if not _wait_io(tls, deadline, want_read=False):
                raise TimeoutError("TLS handshake timed out")


def _tls_wrap_with_deadline(
    ctx: ssl.SSLContext, ip: str, port: int, server_hostname: str | None, timeout: float
) -> tuple[ssl.SSLSocket, float]:
    started = time.monotonic()
    deadline = started + timeout
    sock = socket.create_connection((ip, port), timeout=timeout)
    try:
        sock.setblocking(False)
        tls = ctx.wrap_socket(sock, server_hostname=server_hostname, do_handshake_on_connect=False)
    except BaseException:
        sock.close()
        raise
    try:
        _drive_handshake(tls, deadline)
    except BaseException:
        tls.close()
        raise
    return tls, (time.monotonic() - started) * 1000.0


def _make_verify_ctx() -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.set_alpn_protocols(["h2", "http/1.1"])
    return ctx


def _make_permissive_ctx() -> ssl.SSLContext:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    ctx.set_alpn_protocols(["h2", "http/1.1"])
    return ctx


@dataclass(frozen=True)
class _HandshakeObservation:
    version: str | None
    alpn: str | None
    certificate: bytes | None
    latency: float


def _observe_handshake(
    ctx: ssl.SSLContext, ip: str, port: int, server_hostname: str | None, timeout: float
) -> _HandshakeObservation:
    tls, latency = _tls_wrap_with_deadline(ctx, ip, port, server_hostname, timeout)
    with tls:
        return _HandshakeObservation(tls.version(), tls.selected_alpn_protocol(), tls.getpeercert(binary_form=True), latency)


def _initial_tls_result(sni: str | None) -> dict:
    return {
        "tls13": False,
        "tls_version": None,
        "alpn": None,
        "h2": False,
        "cert_valid": False,
        "cert_subject": None,
        "cert_issuer": None,
        "not_after": None,
        "server_names": [],
        "latency_ms": None,
        "reason": None,
        "sni": sni,
        "sni_discovered": False,
    }


def _verification_error(exc: ssl.SSLCertVerificationError) -> str:
    return f"Certificate did not validate: {getattr(exc, 'verify_message', None) or exc}"


def _observe_named_tls(result: dict, ip: str, port: int, sni: str, timeout: float) -> _HandshakeObservation | None:
    try:
        observed = _observe_handshake(_make_verify_ctx(), ip, port, sni, timeout)
        result["cert_valid"] = True
    except ssl.SSLCertVerificationError as exc:
        result["reason"] = _verification_error(exc)
        try:
            observed = _observe_handshake(_make_permissive_ctx(), ip, port, sni, timeout)
        except (ssl.SSLError, TimeoutError, OSError, UnicodeError) as exc2:
            logger.debug("reality-scan: permissive fallback handshake failed for %s: %s", sni, exc2)
            return None
    result["latency_ms"] = round(observed.latency)
    return observed


def _observe_unnamed_tls(result: dict, ip: str, port: int, timeout: float) -> _HandshakeObservation:
    observed = _observe_handshake(_make_permissive_ctx(), ip, port, None, timeout)
    result["latency_ms"] = round(observed.latency)
    discovered = _first_usable_name(observed.certificate)
    if not discovered:
        result["reason"] = "No usable domain name found in the certificate."
        return observed
    result["sni"] = discovered
    result["sni_discovered"] = True
    try:
        observed = _observe_handshake(_make_verify_ctx(), ip, port, discovered, timeout)
        result["cert_valid"] = True
        result["latency_ms"] = round(observed.latency)
    except ssl.SSLCertVerificationError as exc:
        result["reason"] = _verification_error(exc)
    except (ssl.SSLError, TimeoutError, OSError, UnicodeError) as exc:
        result["reason"] = f"Certificate re-validation failed: {exc}"
    return observed


def _observe_tls(result: dict, ip: str, port: int, sni: str | None, timeout: float) -> _HandshakeObservation | None:
    try:
        if sni is None:
            return _observe_unnamed_tls(result, ip, port, timeout)
        return _observe_named_tls(result, ip, port, sni, timeout)
    except TimeoutError:
        result["reason"] = "Connection timed out."
    except ssl.SSLError as exc:
        result["reason"] = f"TLS handshake failed: {exc}"
    except (ConnectionRefusedError, ConnectionResetError, OSError) as exc:
        result["reason"] = f"Connection failed: {exc}"
    except UnicodeError as exc:
        result["reason"] = f"Server name could not be encoded for TLS: {exc}"
    return None


def _tls_probe(ip: str, port: int, sni: str | None, timeout: float) -> dict:
    result = _initial_tls_result(sni)
    observed = _observe_tls(result, ip, port, sni, timeout)
    if observed is None or observed.version is None:
        return result
    result["tls_version"] = _pretty_tls_version(observed.version)
    result["tls13"] = observed.version == "TLSv1.3"
    result["alpn"] = observed.alpn
    result["h2"] = observed.alpn == "h2"
    result.update(_parse_certificate(observed.certificate))
    return result


def _pretty_tls_version(version: str | None) -> str | None:
    if not version:
        return None
    mapping = {"TLSv1.3": "1.3", "TLSv1.2": "1.2", "TLSv1.1": "1.1", "TLSv1": "1.0"}
    return mapping.get(version, version)


def _tls_length_prefixed(data: bytes) -> bytes:
    return struct.pack(">H", len(data)) + data


def _tls_extension(kind: int, data: bytes) -> bytes:
    return struct.pack(">H", kind) + _tls_length_prefixed(data)


def _client_sni_extension(sni: str | None) -> bytes:
    if not sni:
        return b""
    try:
        sni_bytes = sni.encode("idna")
    except Exception:
        try:
            sni_bytes = sni.encode("ascii")
        except Exception:
            return b""
    if not sni_bytes:
        return b""
    host_entry = b"\x00" + _tls_length_prefixed(sni_bytes)
    return _tls_extension(0x0000, _tls_length_prefixed(host_entry))


def _client_hello_extensions(sni: str | None, x25519_pub: bytes) -> bytes:
    groups = struct.pack(">HHHHH", GROUP_X25519MLKEM768, GROUP_X25519, 0x0017, 0x001E, 0x0018)
    key_share = struct.pack(">H", GROUP_X25519) + _tls_length_prefixed(x25519_pub)
    signature_algorithms = struct.pack(">HHHHHHHH", 0x0403, 0x0804, 0x0401, 0x0503, 0x0805, 0x0501, 0x0806, 0x0601)
    alpn_protocols = b"\x02h2\x08http/1.1"
    return b"".join((
        _client_sni_extension(sni),
        _tls_extension(0x002B, b"\x02\x03\x04"),
        _tls_extension(0x000A, _tls_length_prefixed(groups)),
        _tls_extension(0x0033, _tls_length_prefixed(key_share)),
        _tls_extension(0x000D, _tls_length_prefixed(signature_algorithms)),
        _tls_extension(0x002D, b"\x01\x01"),
        _tls_extension(0x0010, _tls_length_prefixed(alpn_protocols)),
    ))


def _build_client_hello(sni: str | None) -> bytes:
    private_key = _x25519.X25519PrivateKey.generate()
    extensions = _client_hello_extensions(sni, private_key.public_key().public_bytes_raw())
    client_random = os.urandom(32)
    session_id = os.urandom(32)
    cipher_suites = struct.pack(">HHH", 0x1301, 0x1302, 0x1303)
    body = (
        b"\x03\x03" + client_random + bytes([len(session_id)]) + session_id
        + _tls_length_prefixed(cipher_suites) + b"\x01\x00" + _tls_length_prefixed(extensions)
    )
    handshake = b"\x01" + len(body).to_bytes(3, "big") + body
    return b"\x16\x03\x01" + _tls_length_prefixed(handshake)


def _recv_exact(sock: socket.socket, count: int, deadline: float) -> bytes | None:
    buf = b""
    while len(buf) < count:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None
        sock.settimeout(remaining)
        try:
            chunk = sock.recv(count - len(buf))
        except TimeoutError:
            return None
        if not chunk:
            return None
        buf += chunk
    return buf


def _read_tls_record(sock: socket.socket, deadline: float) -> tuple[int, bytes] | None:
    header = _recv_exact(sock, 5, deadline)
    if not header or len(header) < 5:
        return None
    record_length = int.from_bytes(header[3:5], "big")
    payload = _recv_exact(sock, record_length, deadline) if record_length else b""
    return (header[0], payload) if payload is not None else None


def _complete_handshake(buffer: bytes) -> bytes | None:
    if len(buffer) < 4:
        return None
    size = int.from_bytes(buffer[1:4], "big") + 4
    return buffer[:size] if len(buffer) >= size else None


def _read_first_handshake_message(sock: socket.socket, deadline: float) -> bytes | None:
    buffer = b""
    for _ in range(16):
        record = _read_tls_record(sock, deadline)
        if record is None:
            return None
        kind, payload = record
        if not payload:
            continue
        if kind == 0x15:
            return None
        if kind == 0x16:
            buffer += payload
            if (complete := _complete_handshake(buffer)) is not None:
                return complete
    return None


def _hello_extensions(body: bytes):
    offset = 38 + body[34]
    if offset + 2 > len(body):
        return
    total_size = int.from_bytes(body[offset : offset + 2], "big")
    offset += 2
    end = min(offset + total_size, len(body))
    while offset + 4 <= end:
        kind, size = struct.unpack_from(">HH", body, offset)
        start = offset + 4
        yield kind, body[start : start + size]
        offset = start + size


def _parse_server_hello(msg: bytes) -> tuple[bool, int | None, bool]:
    if len(msg) < 4 or msg[0] != 0x02:
        return False, None, False
    body = msg[4:]
    if len(body) < 35:
        return False, None, False
    retry = body[2:34] == _HELLO_RETRY_REQUEST_RANDOM
    selected_group: int | None = None
    is_tls13 = False
    for kind, data in _hello_extensions(body):
        if len(data) < 2:
            continue
        value = int.from_bytes(data[:2], "big")
        if kind == 0x002B and value == 0x0304:
            is_tls13 = True
        elif kind == 0x0033:
            selected_group = value
    return retry, selected_group, is_tls13


def _group_probe(ip: str, port: int, sni: str | None, timeout: float) -> dict:
    result = {"x25519": None, "post_quantum": None, "curve": None}
    try:
        deadline = time.monotonic() + timeout
        with socket.create_connection((ip, port), timeout=timeout) as sock:
            sock.sendall(_build_client_hello(sni))
            msg = _read_first_handshake_message(sock, deadline)
        if not msg:
            return result
        _is_hrr, selected_group, _is_tls13 = _parse_server_hello(msg)
        if selected_group is None:
            return result
        result["curve"] = GROUP_NAMES.get(selected_group, f"0x{selected_group:04x}")
        result["post_quantum"] = selected_group in _POST_QUANTUM_GROUPS
        result["x25519"] = selected_group in _X25519_GROUPS
        return result
    except Exception as exc:
        logger.debug("reality-scan: group probe failed for %s:%s: %s", ip, port, exc)
        return result


def _make_h3_probe_context() -> ssl.SSLContext:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    ctx.set_alpn_protocols(["http/1.1"])
    return ctx


def _read_http_headers(tls: ssl.SSLSocket, deadline: float) -> bytes:
    data = b""
    while len(data) < 32768:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        tls.settimeout(remaining)
        chunk = tls.recv(4096)
        if not chunk:
            break
        data += chunk
        if b"\r\n\r\n" in data:
            break
    return data.split(b"\r\n\r\n", 1)[0]


def _h3_probe(host: str, ip: str, port: int, sni: str | None, timeout: float) -> bool:
    try:
        tls, _ = _tls_wrap_with_deadline(_make_h3_probe_context(), ip, port, sni, timeout)
        deadline = time.monotonic() + timeout
        with tls:
            tls.settimeout(timeout)
            request = (
                f"GET / HTTP/1.1\r\nHost: {sni or host}\r\n"
                "Subscription-Agent: WayLane-RealityScan/1.0\r\nAccept: */*\r\nConnection: close\r\n\r\n"
            )
            tls.sendall(request.encode("ascii", "ignore"))
            headers = _read_http_headers(tls, deadline).decode("latin-1", "ignore")
        return any(line.startswith("alt-svc:") and "h3" in line for line in headers.lower().split("\r\n"))
    except Exception as exc:
        logger.debug("reality-scan: h3 probe failed for %s:%s: %s", ip, port, exc)
        return False


_TLS_REPORT_FIELDS = (
    "sni", "sni_discovered", "tls13", "tls_version", "h2", "alpn", "cert_valid",
    "cert_subject", "cert_issuer", "not_after", "server_names", "latency_ms", "reason",
)


def _scan_result(host: str, ip: str, port: int, tls: dict) -> dict:
    return {
        "target": f"{host}:{port}", "host": host, "ip": ip, "port": port,
        **{field: tls[field] for field in _TLS_REPORT_FIELDS},
        "feasible": False, "x25519": None, "post_quantum": None, "curve": None, "h3": False,
    }


def _scan_sync(host: str, ip: str, port: int, sni: str | None, timeout: float) -> dict:
    tls = _tls_probe(ip, port, sni, timeout)
    result = _scan_result(host, ip, port, tls)
    if tls["tls_version"] is None:
        return result
    effective_sni = tls["sni"]
    group = _group_probe(ip, port, effective_sni, timeout)
    result["x25519"] = group["x25519"]
    result["post_quantum"] = group["post_quantum"]
    result["curve"] = group["curve"]
    result["h3"] = _h3_probe(host, ip, port, effective_sni, timeout)
    result["feasible"], result["reason"] = suitability(
        tls13=result["tls13"], h2=result["h2"], cert_valid=result["cert_valid"],
        x25519=result["x25519"], curve=result["curve"], reason=result["reason"],
    )
    return result


async def scan_reality_target(target: str, timeout: float | None = None) -> dict:
    host, port, sni = parse_target(target)
    clamped = _clamp_timeout(timeout)
    async with _get_scan_semaphore():
        ip = await _resolve_public_ip_async(host, min(clamped, DNS_TIMEOUT))
        loop = asyncio.get_running_loop()
        executor = _get_scan_executor()
        try:
            return await asyncio.wait_for(
                loop.run_in_executor(executor, _scan_sync, host, ip, port, sni, clamped),
                timeout=clamped * 6 + 15,
            )
        except TimeoutError:
            raise RealityScanError("Scan timed out.")
