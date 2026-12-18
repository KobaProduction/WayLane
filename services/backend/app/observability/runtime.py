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

from app.observability.operations import _EVENTS, LOGGER_NAME, emit, safe_fields, set_operation_sink

logger = logging.getLogger(__name__)

_lock = threading.RLock()
_telemetry = None


def _resource_value(name: str, default: str) -> str:
    value = os.getenv(name) or default
    if not re.fullmatch(r"[a-zA-Z0-9_.-]{1,80}", value):
        raise ValueError(f"Invalid telemetry resource label: {name}")
    return value


def _safe_frontend_text(value: object) -> bool:
    return isinstance(value, str) and bool(re.fullmatch(r"[a-zA-Z0-9_.-]{1,80}", value))


def _copy_frontend_fields(source: logging.LogRecord, target: logging.LogRecord) -> None:
    for key in ("event_kind", "route_group", "response_status"):
        value = getattr(source, key, None)
        if _safe_frontend_text(value) or (key == "response_status" and isinstance(value, int)):
            setattr(target, key, value)


def _copy_operation_fields(source: logging.LogRecord, target: logging.LogRecord) -> None:
    if source.name != LOGGER_NAME or not isinstance(source.msg, str) or source.msg not in _EVENTS:
        return
    target.msg = source.msg
    target.__dict__.update(safe_fields(source.msg, source.__dict__))
    ref = getattr(source, "node_ref", None)
    if isinstance(ref, str) and re.fullmatch(r"[a-f0-9]{16}", ref):
        target.node_ref = ref


def _metadata_record(record: logging.LogRecord, *, frontend: bool) -> logging.LogRecord:
    # Preserve complete text only for the reviewed telemetry vocabulary.
    safe_name = re.sub(r"[^a-zA-Z0-9_.-]", "", record.name)[:80] or "runtime"
    content = record.msg if frontend and _safe_frontend_text(record.msg) else "runtime.log"
    return logging.LogRecord(
        name=safe_name,
        level=record.levelno,
        pathname="",
        lineno=0,
        msg=content,
        args=(),
        exc_info=None,
    )


class _MetadataOnlyOTLPHandler(logging.Handler):
    """Sanitize arbitrary application logs before exporting their metadata."""

    def __init__(self, downstream, *, frontend_only: bool = False):
        super().__init__(logging.DEBUG)
        self._downstream = downstream
        self._frontend_only = frontend_only

    def emit(self, record: logging.LogRecord):
        frontend = record.name == "waylane.telemetry"
        if frontend != self._frontend_only:
            return
        if record.name.startswith(("opentelemetry", "urllib3", "httpcore", "httpx")):
            return
        safe = _metadata_record(record, frontend=frontend)
        if frontend:
            _copy_frontend_fields(record, safe)
        _copy_operation_fields(record, safe)
        self._downstream.emit(safe)


def _private_http_collector(host: str) -> bool:
    if "." not in host or host.endswith((".internal", ".local")):
        return True
    if os.getenv("WAYLANE_OTLP_LOCAL_TEST") == "1" and host == "127.0.0.1":
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return any(
        ip in ipaddress.ip_network(cidr)
        for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
    )


def _validate_exporter_destination(endpoint: str, token: str) -> None:
    """Accept configured HTTPS or internal OTLP/HTTP, with optional Bearer."""
    parsed = urlparse(endpoint)
    host = parsed.hostname
    if not host or parsed.scheme not in {"http", "https"} or parsed.username or parsed.password:
        raise RuntimeError("OTLP endpoint must be a credential-free HTTP(S) URL")
    if parsed.query or parsed.fragment or "/v1/" in parsed.path:
        raise RuntimeError("OTLP endpoint must be a base URL without query or signal path")
    # HTTP is intended only for a private Docker/cluster collector.
    if parsed.scheme == "http" and not _private_http_collector(host):
        raise RuntimeError("Plain HTTP OTLP is permitted only on private networks; use HTTPS")


def _backend_resource():
    from opentelemetry.sdk.resources import Resource

    return Resource.create({
        "service.name": _resource_value("OTEL_SERVICE_NAME", "backend"),
        "service.namespace": _resource_value("OTEL_NAMESPACE", os.getenv("OTEL_SERVICE_NAMESPACE") or "WayLane"),
        "deployment.environment.name": _resource_value(
            "DEPLOYMENT_ENVIRONMENT", os.getenv("OTEL_DEPLOYMENT_ENVIRONMENT_NAME") or "development"
        ),
    })


def _frontend_resource(backend_resource):
    from opentelemetry.sdk.resources import Resource

    return Resource.create({
        "service.name": "frontend",
        "service.namespace": backend_resource.attributes["service.namespace"],
        "deployment.environment.name": backend_resource.attributes["deployment.environment.name"],
    })


def _trace_provider(resource, base: str, headers: dict, partial_start: ExitStack):
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    traces = TracerProvider(resource=resource)
    partial_start.callback(traces.shutdown)
    traces.add_span_processor(BatchSpanProcessor(
        OTLPSpanExporter(endpoint=base + "/v1/traces", headers=headers, timeout=4),
        max_queue_size=512,
        max_export_batch_size=64,
    ))
    return traces


def _log_provider(resource, base: str, headers: dict, partial_start: ExitStack):
    from opentelemetry.exporter.otlp.proto.http._log_exporter import OTLPLogExporter
    from opentelemetry.sdk._logs import LoggerProvider
    from opentelemetry.sdk._logs.export import BatchLogRecordProcessor

    provider = LoggerProvider(resource=resource)
    partial_start.callback(provider.shutdown)
    provider.add_log_record_processor(BatchLogRecordProcessor(
        OTLPLogExporter(endpoint=base + "/v1/logs", headers=headers, timeout=4),
        max_queue_size=512,
        max_export_batch_size=64,
    ))
    return provider


def _start_providers(endpoint: str, token: str, partial_start: ExitStack):
    from opentelemetry.sdk._logs import LoggingHandler

    resource = _backend_resource()
    base = endpoint.rstrip("/")
    headers = {"Authorization": "Bearer " + token} if token else {}
    traces = _trace_provider(resource, base, headers, partial_start)
    backend_logs = _log_provider(resource, base, headers, partial_start)
    frontend_logs = _log_provider(_frontend_resource(resource), base, headers, partial_start)
    backend_handler = _MetadataOnlyOTLPHandler(LoggingHandler(logger_provider=backend_logs))
    frontend_handler = _MetadataOnlyOTLPHandler(LoggingHandler(logger_provider=frontend_logs), frontend_only=True)
    return traces, backend_logs, frontend_logs, backend_handler, frontend_handler


def _attach_log_handlers(backend_handler, frontend_handler) -> None:
    # FastAPI/Uvicorn process loggers are not necessarily root-propagating.
    logging.getLogger().addHandler(backend_handler)
    logging.getLogger("uvicorn").addHandler(backend_handler)
    logging.getLogger("waylane.telemetry").addHandler(frontend_handler)


def _bind_app_provider(app, provider) -> None:
    if app is not None:
        app.state.direct_otlp_tracer_provider = provider


def configure_direct_otlp(app=None):
    """Own exporters for an active application lifespan, never the global tracer."""
    global _telemetry
    with _lock, ExitStack() as partial_start:
        if _telemetry is not None:
            _bind_app_provider(app, _telemetry[0])
            return _telemetry
        endpoint = os.getenv("OTLP_ENDPOINT", "").strip()
        token = os.getenv("OTLP_BEARER_TOKEN", "").strip()
        if not endpoint:
            return None
        _validate_exporter_destination(endpoint, token)
        state = _start_providers(endpoint, token, partial_start)
        _attach_log_handlers(state[3], state[4])
        _telemetry = state
        _bind_app_provider(app, state[0])
        set_operation_sink(emit_operation_record)
        partial_start.pop_all()
        logger.info("otel.started")
        emit("backend.telemetry.ready", schema_version=1)
        return state


def flush_and_shutdown_direct_otlp(app=None):
    global _telemetry
    with _lock, ExitStack() as shutdown:
        if app is not None:
            app.state.direct_otlp_tracer_provider = None
        state, _telemetry = _telemetry, None
        set_operation_sink(None)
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
