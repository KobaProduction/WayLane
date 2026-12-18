"""Direct OTLP/HTTP acceptance against a one-shot localhost receiver."""

import logging
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from opentelemetry.proto.collector.logs.v1.logs_service_pb2 import ExportLogsServiceRequest
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest

from app.observability import runtime
from app.routers import browser_telemetry


def test_operation_events_use_only_the_bound_sanitized_sink():
    from app.observability.operations import emit, set_operation_sink

    events = []
    set_operation_sink(events.append)
    try:
        emit("node.heartbeat", xray_supported=True, unrelated="ignored")
        emit("unlisted.event")
    finally:
        set_operation_sink(None)
    emit("node.heartbeat", xray_supported=False)
    assert len(events) == 1 and events[0].xray_supported is True
    assert not hasattr(events[0], "unrelated")


def test_browser_diagnostics_are_structurally_bounded():
    from pydantic import ValidationError

    payload = browser_telemetry.BrowserEvent(
        kind="uncaught_error",
        route_group="dashboard",
    )
    assert payload.model_dump() == {"kind": "uncaught_error", "route_group": "dashboard"}
    assert browser_telemetry.BrowserEvent(kind="render_error", route_group="other").kind == "render_error"
    with pytest.raises(ValidationError):
        browser_telemetry.BrowserEvent(
            kind="uncaught_error",
            route_group="dashboard",
            stack="private-secret",
        )
    with pytest.raises(ValidationError):
        browser_telemetry.BrowserEvent(
            kind="uncaught_error",
            route_group="https://example.test/?token=ABC",
        )


@pytest.mark.asyncio
async def test_browser_diagnostics_per_admin_rate_limit():
    browser_telemetry._events.clear()
    body = browser_telemetry.BrowserEvent(kind="unhandled_rejection", route_group="other")
    for _ in range(10):
        assert (
            await browser_telemetry.capture_browser_error(
                body=body,
                admin=SimpleNamespace(id=12),
            )
        )["accepted"]
    with pytest.raises(HTTPException) as error:
        await browser_telemetry.capture_browser_error(body=body, admin=SimpleNamespace(id=12))
    assert error.value.status_code == 429
    assert (
        await browser_telemetry.capture_browser_error(
            body=body,
            admin=SimpleNamespace(id=13),
        )
    )["accepted"]
    browser_telemetry._events.clear()


def test_otlp_endpoint_is_optional_and_bearer_is_independent(monkeypatch):
    monkeypatch.delenv("OTLP_ENDPOINT", raising=False)
    monkeypatch.setenv("OTLP_BEARER_TOKEN", "unused-without-endpoint")
    assert runtime.configure_direct_otlp() is None

    runtime._validate_exporter_destination("https://example.invalid", "")
    runtime._validate_exporter_destination("https://example.invalid", "optional-token")
    runtime._validate_exporter_destination("http://otel-collector:4318", "")
    runtime._validate_exporter_destination("http://otel-collector:4318", "optional-token")
    runtime._validate_exporter_destination("http://10.0.0.25:4318", "")
    with pytest.raises(RuntimeError):
        runtime._validate_exporter_destination("http://example.invalid:4318", "")
    with pytest.raises(RuntimeError):
        runtime._validate_exporter_destination("http://192.0.2.10:4318", "token")
    with pytest.raises(RuntimeError):
        runtime._validate_exporter_destination("https://user:pass@example.invalid", "")
    with pytest.raises(RuntimeError):
        runtime._validate_exporter_destination("http://otel-collector:4318/?query=1", "")
    assert runtime._telemetry is None


def test_otlp_uses_no_auth_header_when_endpoint_is_set_but_token_is_empty(monkeypatch):
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

    class ExporterCaptured(Exception):
        pass

    seen = {}

    def capture(self, *args, **kwargs):
        seen.update(kwargs)
        raise ExporterCaptured

    monkeypatch.setenv("OTLP_ENDPOINT", "https://telemetry.example.invalid")
    monkeypatch.setenv("OTLP_BEARER_TOKEN", "")
    monkeypatch.setattr(OTLPSpanExporter, "__init__", capture)
    with pytest.raises(ExporterCaptured):
        runtime.configure_direct_otlp()
    assert seen["headers"] == {}
    assert seen["endpoint"] == "https://telemetry.example.invalid/v1/traces"


def test_direct_otlp_logs_traces_are_sanitized(monkeypatch):
    captured = []

    class Collector(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            return

        def do_POST(self):
            n = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(n)
            captured.append(
                (
                    self.path,
                    self.headers.get("Authorization"),
                    self.headers.get("Content-Type"),
                    body,
                )
            )
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.end_headers()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Collector)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        monkeypatch.setenv("OTLP_ENDPOINT", f"http://127.0.0.1:{server.server_port}")
        monkeypatch.setenv("OTLP_BEARER_TOKEN", "synthetic-local-test-bearer")
        monkeypatch.setenv("WAYLANE_OTLP_LOCAL_TEST", "1")
        monkeypatch.setenv("OTEL_NAMESPACE", "WayLane")
        monkeypatch.setenv("OTEL_SERVICE_NAME", "backend")
        monkeypatch.setenv("DEPLOYMENT_ENVIRONMENT", "development")
        monkeypatch.delenv("OTEL_SERVICE_NAMESPACE", raising=False)
        monkeypatch.delenv("OTEL_DEPLOYMENT_ENVIRONMENT_NAME", raising=False)
        providers = runtime.configure_direct_otlp()
        assert providers
        logging.getLogger("waylane.telemetry").warning(
            "browser.error",
            extra={
                "event_kind": "uncaught_error",
                "route_group": "dashboard",
            },
        )
        logging.getLogger("security.issue").error(
            "Sensitive URI /sub/synthetic-super-secret?token=synthetic-secret",
        )
        from uuid import UUID

        from app.observability.operations import emit

        node_uuid = "01234567-89ab-4cde-8f01-23456789abcd"
        emit(
            "node.xray.state", node_uuid=node_uuid,
            desired_generation=15, applied_generation=14, runtime_status="pending",
            token="synthetic-operation-secret", hostname="synthetic-private-host",
        )
        emit("node.heartbeat", node_uuid=node_uuid, stats_readonly=False, xray_supported=True)
        emit("subscription.reconcile", outcome="no_target", target_nodes=0, duration_ms=2)
        emit("node.xray.usage", node_uuid=node_uuid, updated=2, ignored=1,
             billing=False, billed_bytes=0, observed_uplink_bytes=77, observed_downlink_bytes=141)
        emit("node.xray.delivery", node_uuid=node_uuid, generation=15, outcome="synthetic-invalid-status")
        emit("synthetic-secret-unlisted-event", node_uuid=node_uuid)

        with providers[0].get_tracer("waylane.test").start_as_current_span("safe.browser.error"):
            logging.getLogger("waylane.telemetry").warning("http.error")
        traces, backend_logs, frontend_logs, _, _ = providers
        assert traces.force_flush(timeout_millis=3000)
        assert backend_logs.force_flush(timeout_millis=3000)
        assert frontend_logs.force_flush(timeout_millis=3000)
        runtime.flush_and_shutdown_direct_otlp()
        assert {path for path, *_ in captured} >= {"/v1/traces", "/v1/logs"}
        assert all(auth == "Bearer synthetic-local-test-bearer" for _, auth, _, _ in captured)
        assert all("protobuf" in ctype for _, _, ctype, _ in captured)
        log_requests = [
            ExportLogsServiceRequest.FromString(body) for path, _, _, body in captured if path == "/v1/logs"
        ]
        assert any(
            rec.body.string_value == "browser.error"
            for packet in log_requests
            for group in packet.resource_logs
            for scope in group.scope_logs
            for rec in scope.log_records
        )
        expected_identity = {
            "service.namespace": "WayLane",
            "deployment.environment.name": "development",
        }
        names_by_service = {}
        for packet in log_requests:
            for item in packet.resource_logs:
                attrs = {attribute.key: attribute.value.string_value for attribute in item.resource.attributes}
                assert all(attrs[key] == value for key, value in expected_identity.items())
                names_by_service.setdefault(attrs["service.name"], set()).update(
                    rec.body.string_value for scope in item.scope_logs for rec in scope.log_records
                )
        assert "browser.error" in names_by_service["frontend"]
        assert "browser.error" not in names_by_service["backend"]
        frontend_error = [
            rec
            for packet in log_requests
            for group in packet.resource_logs
            if any(
                attr.key == "service.name" and attr.value.string_value == "frontend"
                for attr in group.resource.attributes
            )
            for scope in group.scope_logs
            for rec in scope.log_records
            if rec.body.string_value == "browser.error"
        ]
        assert len(frontend_error) == 1
        safe_fields = {attr.key: attr.value.string_value for attr in frontend_error[0].attributes}
        assert safe_fields["event_kind"] == "uncaught_error"
        assert safe_fields["route_group"] == "dashboard"
        assert "runtime.log" in names_by_service["backend"]
        records = {
            rec.body.string_value: rec
            for packet in log_requests
            for group in packet.resource_logs
            if any(attr.key == "service.name" and attr.value.string_value == "backend"
                   for attr in group.resource.attributes)
            for scope in group.scope_logs
            for rec in scope.log_records
        }
        def fields(event):
            return {attr.key: attr.value for attr in records[event].attributes}

        from hashlib import sha256
        state = fields("node.xray.state")
        assert state["desired_generation"].int_value == 15
        assert state["applied_generation"].int_value == 14
        assert state["runtime_status"].string_value == "pending"
        assert state["node_ref"].string_value == sha256(UUID(node_uuid).bytes).hexdigest()[:16]
        assert "token" not in state and "hostname" not in state
        assert not fields("node.heartbeat")["stats_readonly"].bool_value
        assert fields("node.heartbeat")["xray_supported"].bool_value
        assert fields("subscription.reconcile")["target_nodes"].int_value == 0
        assert fields("node.xray.usage")["observed_uplink_bytes"].int_value == 77
        assert fields("node.xray.usage")["observed_downlink_bytes"].int_value == 141
        assert "outcome" not in fields("node.xray.delivery")
        assert fields("backend.telemetry.ready")["schema_version"].int_value == 1
        assert "node.xray.state" not in names_by_service["frontend"]
        for forbidden in (b"synthetic-secret", b"synthetic-operation-secret",
                          b"synthetic-private-host", b"synthetic-invalid-status", node_uuid.encode()):
            assert all(forbidden not in body for _, _, _, body in captured)

        trace_requests = [
            ExportTraceServiceRequest.FromString(body) for path, _, _, body in captured if path == "/v1/traces"
        ]
        assert any(
            span.name == "safe.browser.error"
            for packet in trace_requests
            for group in packet.resource_spans
            for scope in group.scope_spans
            for span in scope.spans
        )
        for packet in trace_requests:
            for item in packet.resource_spans:
                attrs = {attribute.key: attribute.value.string_value for attribute in item.resource.attributes}
                assert all(attrs[key] == value for key, value in expected_identity.items())
                assert attrs["service.name"] == "backend"

    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=3)


@pytest.mark.asyncio
async def test_unauthenticated_browser_events_are_rejected_and_warn_without_secrets(monkeypatch):
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient

    from app.routers.authentication import get_current

    app = FastAPI()
    app.include_router(browser_telemetry.router)
    recorded = []
    monkeypatch.setattr(browser_telemetry.log, "warning", lambda event, *args, **kwargs: recorded.append(event))

    async def deny():
        raise HTTPException(status_code=401, detail="invalid synthetic token")

    app.dependency_overrides[get_current] = deny
    browser_telemetry._last_denied_warning = None
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for _ in range(2):
            response = await client.post(
                "/api/telemetry/browser",
                json={"kind": "uncaught_error", "route_group": "dashboard"},
                headers={"Authorization": "Bearer synthetic-credential"},
            )
            assert response.status_code == 401
    assert recorded == ["browser.unauthenticated"]
    assert all("synthetic" not in text for text in recorded)


@pytest.mark.asyncio
async def test_authenticated_browser_event_is_accepted_and_logged(monkeypatch):
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient

    from app.routers.authentication import get_current

    app = FastAPI()
    app.include_router(browser_telemetry.router)
    recorded = []
    monkeypatch.setattr(browser_telemetry.log, "warning", lambda event, *args, **kwargs: recorded.append(event))

    async def allow():
        return SimpleNamespace(id=203)

    app.dependency_overrides[get_current] = allow
    browser_telemetry._events.clear()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/telemetry/browser",
            json={"kind": "uncaught_error", "route_group": "settings"},
        )
    assert response.status_code == 202
    assert response.json() == {"accepted": True}
    assert recorded == ["browser.error"]
    browser_telemetry._events.clear()


def test_first_unknown_caller_warning_does_not_wait_for_60s_uptime():
    assert browser_telemetry._warning_due(None, 3.0)
    assert not browser_telemetry._warning_due(3.0, 15.0)
    assert browser_telemetry._warning_due(3.0, 63.0)
