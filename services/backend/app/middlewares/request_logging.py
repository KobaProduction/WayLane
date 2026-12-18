import logging
from time import perf_counter

from h11 import LocalProtocolError
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.request_observability.adapters import request_phases, start_request_phases
from config import subscription_env_settings


def safe_access_path(path: str) -> str:
    """Never include subscription credentials or URL query strings in access logs.

    The public subscription path is operator-configurable, so use the same
    setting as its router instead of hardcoding /sub.
    """
    if path.startswith("/api/management-approvals/"):
        return "/api/management-approvals/[proposal]"
    base = "/" + subscription_env_settings.path.strip("/")
    if path.startswith(base + "/"):
        return base + "/[REDACTED]"
    # PasarGuard can use any legacy prefix. Hide the whole path, including
    # trailing metadata, even on failed lookups or unsupported methods.
    if not path.startswith("/api/") and any(len(part) >= 15 for part in path.split("/")[2:]):
        return "/legacy/[REDACTED]"
    return path


class _RequestResponseLog:
    """Track only per-request timing/status and the ASGI send lifecycle."""

    def __init__(self, send: Send) -> None:
        self.send = send
        self.start_time = perf_counter()
        self.status_code = 500
        self.connection_closed = False

    async def send_response(self, message: Message) -> None:
        if self.connection_closed:
            return
        if message["type"] == "http.response.start":
            self.status_code = int(message.get("status", 500))
        try:
            await self.send(message)
        except LocalProtocolError as exc:
            if "MUST_CLOSE" not in str(exc):
                raise
            self.connection_closed = True

    def write(self, logger: logging.Logger, scope: Scope) -> None:
        process_time_ms = (perf_counter() - self.start_time) * 1000
        client = scope.get("client")
        # Never pass query strings to the access logger.
        logger.info(
            '%s - "%s %s HTTP/%s" %d',
            client[0] if client else "-",
            scope.get("method", "-"),
            safe_access_path(str(scope.get("path", ""))),
            scope.get("http_version", "1.1"),
            self.status_code,
            extra={"process_time": f"{process_time_ms:.2f}ms"},
        )
        phases = request_phases()
        if phases:
            logger.info("request phases: %s", phases)


class RequestProcessTimeLoggingMiddleware:
    def __init__(self, app: ASGIApp, access_logger: logging.Logger):
        self.app = app
        self.access_logger = access_logger

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        response = _RequestResponseLog(send)
        start_request_phases()
        try:
            await self.app(scope, receive, response.send_response)
        except LocalProtocolError as exc:
            if "MUST_CLOSE" not in str(exc):
                raise
        finally:
            response.write(self.access_logger, scope)
