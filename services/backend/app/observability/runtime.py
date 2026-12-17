"""Direct OTLP/HTTP telemetry with sanitized logging and no browser credentials.

The existing stdlib logger remains the runtime logging facade. An OTLP copy
of each selected log uses only event metadata; arbitrary exception messages,
URLs, payloads and stack traces are never forwarded to SigNoz.
"""

import ipaddress
import logging
import os
import re
import threading
from contextlib import ExitStack
from urllib.parse import urlparse

from app.observability.operations import _EVENTS, LOGGER_NAME, emit, safe_fields

logger = logging.getLogger(__name__)

_lock = threading.RLock()
_telemetry = None


def _resource_value(name: str, default: str) -> str:
    value = os.getenv(name) or default
    if not re.fullmatch(r"[a-zA-Z0-9_.-]{1,80}", value):
        raise ValueError(f"Invalid telemetry resource label: {name}")
    return value


class _MetadataOnlyOTLPHandler(logging.Handler):
    """Sanitize arbitrary application logs before exporting their metadata."""

    def __init__(self, downstream, *, frontend_only: bool = False):
        super().__init__(logging.DEBUG)
        self._downstream = downstream
        self._frontend_only = frontend_only

    def emit(self, record: logging.LogRecord):
        if (record.name == "waylane.telemetry") != self._frontend_only:
            return
        if record.name.startswith(("opentelemetry", "urllib3", "httpcore", "httpx")):
            return
        # Preserve complete text only for our own fixed, reviewed telemetry
        # event vocabulary. Application errors can embed bearer credentials,
        # subscription tokens and private data in formatted messages.
        safe_name = re.sub(r"[^a-zA-Z0-9_.-]", "", record.name)[:80] or "runtime"
        content = (
            record.msg
            if record.name == "waylane.telemetry"
            and isinstance(record.msg, str)
            and re.fullmatch(r"[a-zA-Z0-9_.-]{1,80}", record.msg)
            else "runtime.log"
        )
        safe = logging.LogRecord(
            name=safe_name,
            level=record.levelno,
            pathname="",
            lineno=0,
            msg=content,
            args=(),
            exc_info=None,
        )
        if record.name == "waylane.telemetry":
            for key in ("event_kind", "route_group", "response_status"):
                value = getattr(record, key, None)
                if (
                    isinstance(value, str)
                    and re.fullmatch(r"[a-zA-Z0-9_.-]{1,80}", value)
                    or key == "response_status"
                    and isinstance(value, int)
                ):
                    setattr(safe, key, value)
        if record.name == LOGGER_NAME and isinstance(record.msg, str) and record.msg in _EVENTS:
            safe.msg = record.msg
            safe.__dict__.update(safe_fields(record.msg, record.__dict__))
            ref = getattr(record, "node_ref", None)
            if isinstance(ref, str) and re.fullmatch(r"[a-f0-9]{16}", ref):
                safe.node_ref = ref
        self._downstream.emit(safe)


def _validate_exporter_destination(endpoint: str, token: str) -> None:
    """Accept configured HTTPS or internal OTLP/HTTP, with optional Bearer."""
    parsed = urlparse(endpoint)
    host = parsed.hostname
    if not host or parsed.scheme not in {"http", "https"} or parsed.username or parsed.password:
        raise RuntimeError("OTLP endpoint must be a credential-free HTTP(S) URL")
    if parsed.query or parsed.fragment or "/v1/" in parsed.path:
        raise RuntimeError("OTLP endpoint must be a base URL without query or signal path")

    if parsed.scheme == "http":
        # HTTP is intended only for a private Docker/cluster collector.
        # Never disclose an optional Bearer token to an arbitrary public host.
        private_host = "." not in host or host.endswith((".internal", ".local"))
        if not private_host:
            try:
                ip = ipaddress.ip_address(host)
                private_host = any(
                    ip in ipaddress.ip_network(cidr)
                    for cidr in (
                        "10.0.0.0/8",
                        "172.16.0.0/12",
                        "192.168.0.0/16",
                    )
                )
            except ValueError:
                private_host = False
        if os.getenv("WAYLANE_OTLP_LOCAL_TEST") == "1" and host in {"127.0.0.1", "localhost"}:
            private_host = True
        if not private_host:
            raise RuntimeError("Plain HTTP OTLP is permitted only on private networks; use HTTPS")


def configure_direct_otlp(app=None):
    """Own the exporters for the active application lifespan, never the global tracer.

    An empty endpoint disables export. A configured HTTPS or internal HTTP
    endpoint works with or without Bearer; a token only adds Authorization.
    The browser never receives the token.
    """
    global _telemetry
    with _lock, ExitStack() as partial_start:
        if _telemetry is not None:
            if app is not None:
                app.state.direct_otlp_tracer_provider = _telemetry[0]
            return _telemetry
        endpoint = os.getenv("OTLP_ENDPOINT", "").strip()
        token = os.getenv("OTLP_BEARER_TOKEN", "").strip()
        if not endpoint:
            return None
        _validate_exporter_destination(endpoint, token)

        # Lazy imports keep the normal local development runtime simple.
        from opentelemetry.exporter.otlp.proto.http._log_exporter import OTLPLogExporter
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
        from opentelemetry.sdk._logs import LoggerProvider, LoggingHandler
        from opentelemetry.sdk._logs.export import BatchLogRecordProcessor
        from opentelemetry.sdk.resources import Resource
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import BatchSpanProcessor

        res = Resource.create(
            {
                "service.name": _resource_value("OTEL_SERVICE_NAME", "backend"),
                "service.namespace": _resource_value(
                    "OTEL_NAMESPACE", os.getenv("OTEL_SERVICE_NAMESPACE") or "WayLane"
                ),
                "deployment.environment.name": _resource_value(
                    "DEPLOYMENT_ENVIRONMENT", os.getenv("OTEL_DEPLOYMENT_ENVIRONMENT_NAME") or "development"
                ),
            }
        )
        base = endpoint.rstrip("/")
        headers = {"Authorization": "Bearer " + token} if token else {}
        traces = TracerProvider(resource=res)
        partial_start.callback(traces.shutdown)
        traces.add_span_processor(
            BatchSpanProcessor(
                OTLPSpanExporter(endpoint=base + "/v1/traces", headers=headers, timeout=4),
                max_queue_size=512,
                max_export_batch_size=64,
            )
        )

        def new_log_provider(resource):
            provider = LoggerProvider(resource=resource)
            partial_start.callback(provider.shutdown)
            provider.add_log_record_processor(
                BatchLogRecordProcessor(
                    OTLPLogExporter(endpoint=base + "/v1/logs", headers=headers, timeout=4),
                    max_queue_size=512,
                    max_export_batch_size=64,
                )
            )
            return provider

        backend_logs = new_log_provider(res)
        frontend_resource = Resource.create(
            {
                "service.name": "frontend",
                "service.namespace": res.attributes["service.namespace"],
                "deployment.environment.name": res.attributes["deployment.environment.name"],
            }
        )
        frontend_logs = new_log_provider(frontend_resource)

        # Only the Backend owns OTLP credentials. The authenticated browser
        # relay uses a dedicated SDK resource so SigNoz can distinguish frontend
        # diagnostics from the Backend's own runtime log records.
        backend_handler = _MetadataOnlyOTLPHandler(LoggingHandler(logger_provider=backend_logs))
        frontend_handler = _MetadataOnlyOTLPHandler(
            LoggingHandler(logger_provider=frontend_logs),
            frontend_only=True,
        )
        # FastAPI/Uvicorn process loggers are not necessarily root-propagating.
        logging.getLogger().addHandler(backend_handler)
        logging.getLogger("uvicorn").addHandler(backend_handler)
        logging.getLogger("waylane.telemetry").addHandler(frontend_handler)
        _telemetry = (traces, backend_logs, frontend_logs, backend_handler, frontend_handler)
        if app is not None:
            app.state.direct_otlp_tracer_provider = traces
        partial_start.pop_all()
        logger.info("otel.started")
        emit("backend.telemetry.ready", schema_version=1)
        return _telemetry


def flush_and_shutdown_direct_otlp(app=None):
    global _telemetry
    with _lock, ExitStack() as shutdown:
        if app is not None:
            app.state.direct_otlp_tracer_provider = None
        state, _telemetry = _telemetry, None
        if state is None:
            return
        traces, backend_logs, frontend_logs, backend_handler, frontend_handler = state
        logging.getLogger().removeHandler(backend_handler)
        logging.getLogger("uvicorn").removeHandler(backend_handler)
        logging.getLogger("waylane.telemetry").removeHandler(frontend_handler)
        for provider in (frontend_logs, backend_logs, traces):
            shutdown.callback(provider.shutdown)


def emit_operation_record(record: logging.LogRecord) -> None:
    """Use the Backend OTLP handler directly, independent of console log levels."""
    state = _telemetry
    if state is not None:
        state[3].handle(record)
