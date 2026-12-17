import re
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

ACME_RENEW_BEFORE = timedelta(days=7)  # OpenFlare's established renewal lead time.
ACME_TIMEOUT_SECONDS = 420
DOMAIN_PATTERN = re.compile(r"^(?:\*\.)?(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
EMAIL_PATTERN = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


class AcmeError(ValueError):
    """An ACME request or local runner failed safely."""


def normalize_domains(domains: list[str]) -> list[str]:
    if not 1 <= len(domains) <= 20:
        raise AcmeError("Specify between 1 and 20 DNS domain names")
    result = []
    for domain in domains:
        domain = domain.strip().lower().rstrip(".")
        if not DOMAIN_PATTERN.fullmatch(domain):
            raise AcmeError(f"Invalid public DNS domain: {domain[:100]}")
        if domain not in result:
            result.append(domain)
    return result


def validate_email(email: str) -> str:
    email = email.strip()
    if len(email) > 254 or not EMAIL_PATTERN.fullmatch(email):
        raise AcmeError("A valid ACME contact email is required")
    return email


def is_renewal_due(not_after: datetime | None, now: datetime | None = None) -> bool:
    if not not_after:
        return True
    if not_after.tzinfo is None:
        not_after = not_after.replace(tzinfo=UTC)
    return not_after <= (now or datetime.now(UTC)) + ACME_RENEW_BEFORE


class OrderMissing(Exception):
    pass


class DnsAccountMissing(Exception):
    pass


class TlsPresetMissing(Exception):
    pass


class OrderConflict(Exception):
    pass


class OrderActive(Exception):
    pass


class DnsAccountConflict(Exception):
    pass


class DnsAccountLinked(Exception):
    pass


@dataclass(frozen=True)
class OrderRequest:
    name: str
    dns_account_id: str
    email: str
    domains: list[str]
    environment: str
    auto_renew: bool
    preset_id: str | None


@dataclass(frozen=True)
class PendingOrder:
    id: str
    request: OrderRequest


@dataclass(frozen=True)
class Claim:
    order_id: str
    token: str
    started_at: datetime
    expires_at: datetime


@dataclass(frozen=True)
class DueSelection:
    now: datetime
    pending_before: datetime
    limit: int = 100
    renewal_statuses: tuple[str, str] = ("ready", "error")


@dataclass(frozen=True)
class IssuanceInputs:
    order_id: str
    name: str
    email: str
    domains: list[str]
    environment: str
    encrypted_dns_token: str = field(repr=False)
    encrypted_zone_token: str | None = field(repr=False)
    encrypted_lego_state: str | None = field(repr=False)


@dataclass(frozen=True)
class IssuedCertificate:
    certificate_pem: str = field(repr=False)
    private_key: str = field(repr=False)
    encrypted_state: str = field(repr=False)
    fingerprint_sha256: str
    subject: str
    not_after: datetime


@dataclass(frozen=True)
class LockedOrder:
    status: str
    lease_token: str | None
    preset_id: str | None

    def owns(self, claim: Claim) -> bool:
        return self.status == "running" and self.lease_token == claim.token


@dataclass(frozen=True)
class PresetRevision:
    fingerprint_sha256: str
    revision: int


@dataclass(frozen=True)
class DnsAccountInput:
    name: str
    dns_token: str = field(repr=False)
    zone_token: str | None = field(repr=False)


@dataclass(frozen=True)
class DnsAccountPatch:
    name: str | None
    dns_token: str | None = field(repr=False)
    zone_token: str | None = field(repr=False)
    replace_zone_token: bool


def prepare_order(body: OrderRequest) -> OrderRequest:
    if body.environment not in ("staging", "production"):
        raise AcmeError("Choose staging or production")
    domains = normalize_domains(body.domains)
    email = validate_email(body.email)
    return OrderRequest(
        body.name.strip(), body.dns_account_id, email, domains, body.environment, body.auto_renew, body.preset_id,
    )


def safe_failure(exc: Exception) -> str:
    if isinstance(exc, AcmeError):
        return str(exc)[:256]
    return "ACME issue or deployment failed; check server diagnostics"
