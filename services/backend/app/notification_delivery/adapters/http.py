"""Notification HTTP transport and client-scoped TLS configuration."""

import ssl
from logging import Logger

import aiohttp
import certifi

from app.models.settings import WebhookInfo


def create_outbound_ssl_context() -> ssl.SSLContext:
    """Use native and Mozilla roots, exclusively for the outbound client."""
    context = ssl.create_default_context()
    context.load_verify_locations(cafile=certifi.where())
    return context


def create_outbound_http_session(*, proxy: str | None = None, timeout_seconds: float = 10) -> aiohttp.ClientSession:
    return aiohttp.ClientSession(
        connector=aiohttp.TCPConnector(ssl=create_outbound_ssl_context()),
        timeout=aiohttp.ClientTimeout(total=timeout_seconds),
        proxy=proxy,
    )


async def send_webhook(
    client: aiohttp.ClientSession, webhook: WebhookInfo, payloads: list[dict], *, logger: Logger,
) -> bool:
    headers = {"x-webhook-secret": webhook.secret} if webhook.secret else None
    try:
        async with client.post(webhook.url, json=payloads, headers=headers) as response:
            if response.status in (200, 201, 202, 204):
                return True
            # Response bodies and URLs can contain credentials or unbounded data.
            logger.warning("Webhook delivery failed with HTTP %s", response.status)
    except (aiohttp.ClientError, TimeoutError):
        logger.warning("Webhook delivery failed due to a connection error or timeout")
    return False
