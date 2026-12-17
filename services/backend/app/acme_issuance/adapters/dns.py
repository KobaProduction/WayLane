"""Read-only Cloudflare credential checks; issuance proves DNS write access."""

import httpx
from pydantic import BaseModel


class DNSAccountVerification(BaseModel):
    status: str
    dns_token_active: bool | None = None
    zone_read: bool | None = None
    message: str


async def verify_cloudflare_account(dns_token: str, zone_token: str | None) -> DNSAccountVerification:
    """Check only the fixed Cloudflare API; never expose tokens or response bodies."""
    result = DNSAccountVerification(status="failed", message="Cloudflare verification failed")
    try:
        async with httpx.AsyncClient(
            base_url="https://api.cloudflare.com/client/v4/",
            timeout=10.0, follow_redirects=False, trust_env=False,
        ) as client:
            if not await _validate_dns_token(client, result, dns_token):
                return result
            return await _check_zone_read(client, result, zone_token or dns_token)
    except httpx.TimeoutException:
        result.message = "Cloudflare verification timed out"
    except httpx.RequestError:
        result.message = "Cloudflare API connection failed"
    except httpx.HTTPStatusError as exc:
        result.message = f"Cloudflare API returned HTTP {exc.response.status_code}"
    except (ValueError, TypeError, AttributeError):
        result.message = "Cloudflare returned an invalid response"
    return result


async def _validate_dns_token(client, result: DNSAccountVerification, token: str) -> bool:
    response = await client.get("user/tokens/verify", headers={"Authorization": f"Bearer {token}"})
    if response.status_code in (400, 401, 403):
        result.dns_token_active = False
        result.message = "Cloudflare rejected the DNS token or its IP restrictions"
        return False
    response.raise_for_status()
    payload = response.json()
    if payload.get("success") is not True or (payload.get("result") or {}).get("status") != "active":
        result.dns_token_active = False
        result.message = "Cloudflare DNS token is not active"
        return False
    result.dns_token_active = True
    return True


async def _check_zone_read(client, result: DNSAccountVerification, token: str) -> DNSAccountVerification:
    response = await client.get("zones", params={"per_page": 5}, headers={"Authorization": f"Bearer {token}"})
    if response.status_code in (400, 401, 403):
        result.zone_read = False
        result.message = "Cloudflare rejected Zone Read access"
        return result
    response.raise_for_status()
    payload = response.json()
    result.zone_read = payload.get("success") is True and isinstance(payload.get("result"), list) and bool(payload["result"])
    if not result.zone_read:
        result.message = "No accessible DNS zones found"
        return result
    result.status = "verified"
    result.message = "Token active and Zone Read verified; DNS Edit requires successful DNS-01 issuance"
    return result
