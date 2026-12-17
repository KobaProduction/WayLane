"""Use the real ASGI lifespan and SDK, with no external HTTP exporters."""

import logging

import pytest
from fastapi.testclient import TestClient
from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http import _log_exporter, trace_exporter
from opentelemetry.sdk._logs.export import LogRecordExporter, LogRecordExportResult
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor, SpanExporter, SpanExportResult

import dashboard
from app import app_factory
from app.jobs import send_notifications
from app.nats import scheduler_rpc
from app.notification_delivery.adapters import queue_manager
from app.observability import runtime
from config import nats_settings, runtime_settings, server_settings
from role import Role


class SpanSink(SpanExporter):
    def __init__(self):
        self.items = []
        self.closed = 0

    def export(self, spans):
        self.items.extend(spans)
        return SpanExportResult.SUCCESS

    def shutdown(self):
        self.closed += 1


class LogSink(LogRecordExporter):
    def __init__(self):
        self.items = []
        self.closed = 0

    def export(self, batch):
        self.items.extend(batch)
        return LogRecordExportResult.SUCCESS

    def shutdown(self):
        self.closed += 1

    def force_flush(self, timeout_millis=30_000):
        return True


@pytest.fixture
def app_without_other_runtime_effects(monkeypatch):
    def skip(*_args, **_kwargs):
        return None

    async def skip_async(*_args, **_kwargs):
        return None

    monkeypatch.setattr(runtime_settings, "role", Role.ALL_IN_ONE)
    monkeypatch.setattr(runtime_settings, "debug", False)
    monkeypatch.setattr(server_settings, "workers", 1)
    monkeypatch.setattr(nats_settings, "enabled", False)
    monkeypatch.setattr(dashboard, "setup_dashboard", skip)
    for name in ("_register_local_managers", "_register_jobs", "_register_scheduler_hooks", "_register_nats_handlers"):
        monkeypatch.setattr(app_factory, name, skip)
    for owner, names in [
        (scheduler_rpc, ("start_scheduler_rpc", "stop_scheduler_rpc")),
        (queue_manager, ("initialize_queues", "shutdown_webhook_queue")),
        (send_notifications, ("send_pending_notifications_before_shutdown",)),
    ]:
        for name in names:
            monkeypatch.setattr(owner, name, skip_async)
    monkeypatch.delenv("OTEL_SDK_DISABLED", raising=False)
    monkeypatch.setenv("OTLP_ENDPOINT", "https://local-fake-collector.invalid")
    monkeypatch.setenv("OTLP_BEARER_TOKEN", "")
    return app_factory.create_app


def _only_owned_log_handlers():
    return tuple(
        tuple(handler for handler in logging.getLogger(name).handlers if isinstance(handler, runtime._MetadataOnlyOTLPHandler))
        for name in ("", "uvicorn", "waylane.telemetry")
    )


def _attach_ambient_parent(app, sdk, observed):
    @app.middleware("http")
    async def ambient(request, call_next):
        with sdk.get_tracer("test.foreign").start_as_current_span("caller") as span:
            observed.append(span.get_span_context())
            return await call_next(request)


def test_two_configured_lifespans_export_and_keep_the_global_sdk_untouched(
    app_without_other_runtime_effects, monkeypatch,
):
    spans, logs, ambient = [], [], []
    foreign = TracerProvider(shutdown_on_exit=False)
    foreign_spans = SpanSink()
    foreign.add_span_processor(SimpleSpanProcessor(foreign_spans))
    monkeypatch.setattr(trace, "get_tracer_provider", lambda: foreign)

    def forbidden(*_args, **_kwargs):
        pytest.fail("The application attempted to register a process-global tracer")

    def span_factory(**_kwargs):
        sink = SpanSink()
        spans.append(sink)
        return sink

    def log_factory(**_kwargs):
        sink = LogSink()
        logs.append(sink)
        return sink

    monkeypatch.setattr(trace, "set_tracer_provider", forbidden)
    monkeypatch.setattr(trace_exporter, "OTLPSpanExporter", span_factory)
    monkeypatch.setattr(_log_exporter, "OTLPLogExporter", log_factory)
    before = _only_owned_log_handlers()
    owned = []
    try:
        for run in range(2):
            app = app_without_other_runtime_effects()
            _attach_ambient_parent(app, foreign, ambient)
            with TestClient(app) as client:
                owned.append(app.state.direct_otlp_tracer_provider)
                handlers = _only_owned_log_handlers()
                assert all(len(current) == len(last) + 1 for current, last in zip(handlers, before, strict=True))
                assert client.get("/health").status_code == 200
            assert app.state.direct_otlp_tracer_provider is None
            assert _only_owned_log_handlers() == before and runtime._telemetry is None
            assert len(spans) == run + 1 and len(logs) == (run + 1) * 2
            assert spans[run].closed == 1
            request_span, = spans[run].items
            assert request_span.name == "http.server.request"
            assert request_span.context.trace_id == ambient[run].trace_id
            assert request_span.parent.span_id == ambient[run].span_id
            assert request_span.attributes["http.response.status_code"] == 200
        assert owned[0] is not owned[1]
        assert [sink.closed for sink in logs] == [1, 1, 1, 1]

        monkeypatch.setenv("OTLP_ENDPOINT", "")
        without_exporter = app_without_other_runtime_effects()
        with TestClient(without_exporter) as client:
            assert client.get("/health").status_code == 200
            assert runtime._telemetry is None
        assert len(spans) == 2 and len(logs) == 4
        assert [span.name for span in foreign_spans.items].count("http.server.request") == 1
        assert trace.get_tracer_provider() is foreign and foreign_spans.closed == 0
    finally:
        foreign.shutdown()


def test_failed_exporter_start_releases_already_created_app_providers(
    app_without_other_runtime_effects, monkeypatch,
):
    spans = SpanSink()
    logs = LogSink()
    calls = []

    def log_factory(**_kwargs):
        calls.append(1)
        if len(calls) == 2:
            raise RuntimeError("synthetic log startup failure")
        return logs

    monkeypatch.setattr(trace_exporter, "OTLPSpanExporter", lambda **_: spans)
    monkeypatch.setattr(_log_exporter, "OTLPLogExporter", log_factory)

    before = _only_owned_log_handlers()
    with pytest.raises(RuntimeError, match="synthetic log startup failure"), TestClient(app_without_other_runtime_effects()):
        pytest.fail("A failed OTLP startup unexpectedly yielded")
    assert spans.closed == logs.closed == 1
    assert runtime._telemetry is None and _only_owned_log_handlers() == before
