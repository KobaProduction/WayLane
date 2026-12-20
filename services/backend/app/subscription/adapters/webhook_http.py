"""Resolve once and connect to the validated IP, preserving HTTP Host and TLS identity."""

import asyncio
import socket

import httpx

from app.subscription.adapters.owner_settings import validate_webhook_url


async def _destination(url: httpx.URL, private: bool) -> httpx.URL:
    try:
        records = await asyncio.get_running_loop().getaddrinfo(
            url.raw_host.decode(), url.port or (443 if url.scheme == "https" else 80), type=socket.SOCK_STREAM,
        )
    except OSError as error:
        raise httpx.ConnectError("Webhook destination resolution failed") from error
    if not records:
        raise httpx.ConnectError("No webhook address")
    target = url.copy_with(host=records[0][4][0])
    validate_webhook_url(str(target), allow_private_network=private)
    return target


async def webhook_status(url: str, private: bool, timeout: float, body: bytes, headers: dict) -> int:
    original = httpx.URL(validate_webhook_url(url, allow_private_network=private))
    headers = {**headers, "Host": original.netloc.decode()}
    try:
        async with asyncio.timeout(timeout), httpx.AsyncClient(
            timeout=httpx.Timeout(timeout, connect=min(2.0, timeout)), follow_redirects=False, trust_env=False,
        ) as client:
            target = await _destination(original, private)
            async with client.stream(
                "POST", target, content=body, headers=headers, extensions={"sni_hostname": original.raw_host.decode()},
            ) as response:
                return response.status_code
    except TimeoutError as error:
        raise httpx.TimeoutException("Webhook request timed out") from error
