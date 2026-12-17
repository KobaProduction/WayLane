"""Cloudflare DNS-01 ACME issuance adapted from OpenFlare's lego workflow.

No OpenFlare source is copied. Lego v5 is invoked with arguments (no shell);
DNS tokens, ACME account state and certificate private keys are encrypted.
The CA is restricted to Let's Encrypt staging and production.
"""

import io
import os
import shutil
import subprocess
import tarfile
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from cryptography import x509

from app.acme_issuance.adapters import LegoIssuer, SqlAcmeIssuanceStore
from app.acme_issuance.application import Issuance, issue_due
from app.acme_issuance.domain import (
    ACME_RENEW_BEFORE,
    ACME_TIMEOUT_SECONDS,
    AcmeError,
    is_renewal_due,
    normalize_domains,
    validate_email,
)
from app.db import GetDB
from app.operation.tls_presets import _vault, encrypt_private_key, validate_certificate_pair

__all__ = [
    "ACME_RENEW_BEFORE",
    "ACME_TIMEOUT_SECONDS",
    "AcmeError",
    "due_orders",
    "encrypt_private_key",
    "is_renewal_due",
    "issue_order",
    "normalize_domains",
    "run_due_once",
    "validate_email",
]


def _secure_dir() -> Path:
    root = Path(os.environ.get("WAYLANE_ACME_WORK_DIR", ".runtime/acme")).resolve()
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    if root.stat().st_mode & 0o077:
        root.chmod(0o700)
    return root


def _archive(directory: Path) -> str:
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w:gz") as tar:
        for child in directory.rglob("*"):
            if child.is_file() and not child.is_symlink():
                tar.add(child, arcname=child.relative_to(directory), recursive=False)
    return _vault().encrypt(stream.getvalue()).decode()


def _restore(archive: str, directory: Path) -> None:
    from cryptography.fernet import InvalidToken

    try:
        data = _vault().decrypt(archive.encode())
    except InvalidToken as exc:
        raise AcmeError("Cannot decrypt persisted ACME account state") from exc
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        for member in tar.getmembers():
            if not member.isfile() or member.name.startswith("/") or ".." in Path(member.name).parts:
                raise AcmeError("Invalid ACME state archive")
        tar.extractall(directory, filter="data")


def _certificate_matches_domains(pem: str, domains: list[str]) -> None:
    try:
        cert = x509.load_pem_x509_certificate(pem.encode())
        names = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(
            x509.DNSName
        )
    except (ValueError, x509.ExtensionNotFound) as exc:
        raise AcmeError("ACME issuer returned a certificate without DNS subject alternative names") from exc
    if not set(domains).issubset({name.lower() for name in names}):
        raise AcmeError("ACME certificate does not include all requested DNS names")


def _lego_failure_message(result: subprocess.CompletedProcess) -> str:
    """Map known failures to fixed categories, never include raw provider output."""
    output = b" ".join(part for part in (result.stdout, result.stderr) if isinstance(part, bytes)).lower()
    if any(marker in output for marker in (b"time limit exceeded", b"propagation timeout", b"propagation: time", b"could not find the start of authority", b"could not determine authoritative nameservers")):
        detail = "DNS propagation or authoritative nameserver lookup failed"
    elif any(marker in output for marker in (b"urn:ietf:params:acme:error:unauthorized", b"urn:ietf:params:acme:error:dns", b"urn:ietf:params:acme:error:caa")):
        detail = "ACME CA rejected domain validation or DNS policy"
    elif any(marker in output for marker in (b"invalid api token", b"authentication error", b"invalid access token", b"permission denied", b"authentication failed")):
        detail = "DNS provider credentials or permissions rejected"
    elif b"rate limit" in output or b"ratelimited" in output:
        detail = "CA or DNS provider rate limit reached"
    else:
        detail = "unclassified ACME client error"
    return f"ACME client failed (exit status {result.returncode}): {detail}"


def _run_lego(
    *,
    order_id: str,
    email: str,
    domains: list[str],
    environment: str,
    dns_token: str,
    zone_token: str | None,
    encrypted_state: str | None,
) -> tuple[str, str, str]:
    """Return fullchain, private key and encrypted lego state. No secret output."""
    if environment not in {"staging", "production"}:
        raise AcmeError("Unknown ACME environment")
    if not dns_token:
        raise AcmeError("Cloudflare DNS API token is missing")
    executable = os.environ.get("WAYLANE_LEGO_BIN") or shutil.which("lego")
    if not executable or not Path(executable).is_file():
        raise AcmeError("lego v5 CLI is not installed/configured (WAYLANE_LEGO_BIN)")
    with tempfile.TemporaryDirectory(prefix="issue-", dir=_secure_dir()) as temp:
        home = Path(temp)
        if encrypted_state:
            _restore(encrypted_state, home)
        args = [
            executable,
            "run",
            "--path", str(home),
            "--cert.name", order_id,
            "--dns", "cloudflare",
            "--server", "letsencrypt-staging" if environment == "staging" else "letsencrypt",
            "--email", email,
            "--accept-tos",
            "--key-type", "EC256",
        ]
        for domain in domains:
            args.extend(("--domains", domain))
        # Do not pass account credentials on the command line or in logs.
        process_env = {key: value for key, value in os.environ.items() if not key.startswith("CF_")}
        if not process_env.get("LEGO_DNS_RESOLVERS", "").strip():
            process_env.pop("LEGO_DNS_RESOLVERS", None)
        process_env["CF_DNS_API_TOKEN"] = dns_token
        if zone_token:
            process_env["CF_ZONE_API_TOKEN"] = zone_token
        try:
            result = subprocess.run(
                args,
                env=process_env,
                cwd=home,
                capture_output=True,
                timeout=ACME_TIMEOUT_SECONDS,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise AcmeError("ACME DNS-01 attempt timed out") from exc
        except OSError as exc:
            raise AcmeError("ACME client could not be executed") from exc
        if result.returncode != 0:
            # Raw lego output might disclose a provider token, so never return it.
            raise AcmeError(_lego_failure_message(result))
        certificate = home / "certificates" / f"{order_id}.crt"
        private_key = home / "certificates" / f"{order_id}.key"
        if not certificate.is_file() or not private_key.is_file():
            raise AcmeError("ACME client finished without expected certificate files")
        cert_text = certificate.read_text()
        key_text = private_key.read_text()
        validate_certificate_pair(cert_text, key_text)
        _certificate_matches_domains(cert_text, domains)
        return cert_text, key_text, _archive(home)


def _issuance() -> Issuance:
    return Issuance(SqlAcmeIssuanceStore(GetDB), LegoIssuer(_run_lego), lambda: datetime.now(UTC), lambda: str(uuid4()))


async def issue_order(order_id: str) -> None:
    """One issued order at a time; status is persistent for the frontend."""
    await _issuance().issue(order_id)


async def due_orders() -> list[str]:
    """Select due renewals, abandoned first issues and expired leases."""
    return await _issuance().due()


async def run_due_once() -> int:
    return await issue_due(due_orders, issue_order)
