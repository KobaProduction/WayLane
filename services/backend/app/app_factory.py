import warnings

from fastapi import FastAPI, Request, status
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.routing import APIRoute
from sqlalchemy.exc import DBAPIError

from app.db.base import database_pool_summary
from app.lifecycle import CleanupPhase, Lifecycle
from app.middlewares import setup_middleware
from app.nats import is_multi_worker, require_nats_if_multiworker
from app.nats.message import MessageTopic
from app.nats.router import router
from app.observability.adapters.logging import get_logger
from app.settings import handle_settings_message
from app.utils.openapi_contracts import document_core_service_keys
from app.version import __version__
from config import database_settings, runtime_settings, server_settings, subscription_env_settings

logger = get_logger("app-factory")

# Swagger UI ships no dark theme; hand-tune one instead of the harsher filter-invert hack
# (and instead of swagger-ui-dist's built-in `html.dark-mode` theme, which reads too dark).
_SWAGGER_DARK_CSS = """
    <style>
        body {
            background-color: #22262b;
            color: #c9d1d9;
        }
        .swagger-ui { color: #c9d1d9; }
        .swagger-ui .topbar { background-color: #1c2024; }
        .swagger-ui .info .title,
        .swagger-ui .info li, .swagger-ui .info p, .swagger-ui .info table,
        .swagger-ui .scheme-container .schemes-title,
        .swagger-ui label, .swagger-ui .opblock-tag,
        .swagger-ui .opblock .opblock-summary-operation-id,
        .swagger-ui .opblock .opblock-summary-path,
        .swagger-ui .opblock .opblock-summary-path__deprecated,
        .swagger-ui .opblock .opblock-summary-description,
        .swagger-ui .parameter__name, .swagger-ui .parameter__type,
        .swagger-ui .parameter__in, .swagger-ui .prop-type,
        .swagger-ui table thead tr td, .swagger-ui table thead tr th,
        .swagger-ui .response-col_status, .swagger-ui .response-col_links,
        .swagger-ui .tab li, .swagger-ui .opblock-description-wrapper p,
        .swagger-ui .btn, .swagger-ui section.models h4,
        .swagger-ui section.models .model-container,
        .swagger-ui .model, .swagger-ui .model-title,
        .swagger-ui .model-toggle:after {
            color: #c9d1d9;
        }
        .swagger-ui .scheme-container,
        .swagger-ui section.models,
        .swagger-ui section.models .model-container,
        .swagger-ui .opblock-tag {
            background-color: #262b31;
            border-color: #3a3f45;
        }
        .swagger-ui .opblock {
            background-color: #262b31;
            border-color: #3a3f45;
        }
        .swagger-ui .opblock .opblock-section-header {
            background-color: #262b31cc;
        }
        .swagger-ui .opblock.opblock-get { border-color: #3a6ea5; background: #1f2b36; }
        .swagger-ui .opblock.opblock-get .opblock-summary-method { background: #3a6ea5; }
        .swagger-ui .opblock.opblock-post { border-color: #3f9142; background: #1f3323; }
        .swagger-ui .opblock.opblock-post .opblock-summary-method { background: #3f9142; }
        .swagger-ui .opblock.opblock-put { border-color: #a3752f; background: #332a1c; }
        .swagger-ui .opblock.opblock-put .opblock-summary-method { background: #a3752f; }
        .swagger-ui .opblock.opblock-delete { border-color: #a5423a; background: #332020; }
        .swagger-ui .opblock.opblock-delete .opblock-summary-method { background: #a5423a; }
        .swagger-ui .opblock.opblock-patch { border-color: #3a9187; background: #1c3230; }
        .swagger-ui .opblock.opblock-patch .opblock-summary-method { background: #3a9187; }
        .swagger-ui input, .swagger-ui select, .swagger-ui textarea {
            background-color: #1c2024;
            color: #c9d1d9;
            border-color: #3a3f45;
        }
        .swagger-ui .btn {
            background-color: #2d333b;
            border-color: #3a3f45;
        }
        .swagger-ui .highlight-code, .swagger-ui .microlight {
            background-color: #1c2024;
        }
        .swagger-ui .body-param__example {
            background-color: #1c2024;
            color: #c9d1d9;
        }
        .swagger-ui .responses-inner h4, .swagger-ui .responses-inner h5 {
            color: #c9d1d9;
        }
        .swagger-ui .model-box {
            background-color: #1c2024;
        }
        .swagger-ui .dialog-ux .backdrop-ux {
            background: rgba(0, 0, 0, 0.6);
        }
        .swagger-ui .dialog-ux .modal-ux {
            background-color: #262b31;
            border-color: #3a3f45;
        }
        .swagger-ui .dialog-ux .modal-ux-header,
        .swagger-ui .dialog-ux .modal-ux-content {
            border-color: #3a3f45;
        }
        .swagger-ui .dialog-ux .modal-ux-header h3,
        .swagger-ui .dialog-ux .modal-ux-content h4,
        .swagger-ui .dialog-ux .modal-ux-content h5,
        .swagger-ui .dialog-ux .modal-ux-content p,
        .swagger-ui .dialog-ux .modal-ux-content label,
        .swagger-ui .dialog-ux .modal-ux-content .auth-container p,
        .swagger-ui .dialog-ux .modal-ux-content .auth-container h4,
        .swagger-ui .dialog-ux .modal-ux-content .auth-container em {
            color: #c9d1d9;
        }
        .swagger-ui .dialog-ux .modal-ux-content input {
            background-color: #1c2024;
            color: #c9d1d9;
            border-color: #3a3f45;
        }
        .swagger-ui .dialog-ux .auth-container {
            border-color: #3a3f45;
        }
        .swagger-ui .dialog-ux .close-modal svg {
            fill: #c9d1d9;
        }
    </style>
"""


def _setup_swagger_ui(app: FastAPI) -> None:
    if not runtime_settings.docs:
        return

    @app.get("/docs", include_in_schema=False)
    async def custom_swagger_ui_html() -> HTMLResponse:
        response = get_swagger_ui_html(
            openapi_url=app.openapi_url,
            title=f"{app.title} - Swagger UI",
            swagger_ui_parameters={"docExpansion": "none"},
        )
        html = response.body.decode().replace("</head>", f"{_SWAGGER_DARK_CSS}</head>")
        return HTMLResponse(html)


def _log_database_pool_budget() -> None:
    process_count = max(server_settings.workers or 1, 1) if runtime_settings.role.runs_panel else 1
    logger.info(database_pool_summary(database_settings, process_count))


async def _ignore_worker_sync_message(_: dict):
    return None


async def database_operational_error_handler(request: Request, exc: DBAPIError):
    route = request.scope.get("route")
    template = route.path if isinstance(route, APIRoute) else "<unmatched>"
    logger.warning("Database unavailable on route %s (%s)", template, type(exc).__name__)
    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={"detail": "Database temporarily unavailable"},
    )


def _use_route_names_as_operation_ids(app: FastAPI) -> None:
    def _simplify_operation_ids(routes):
        for route in routes:
            if isinstance(route, APIRoute):
                route.operation_id = route.name
            elif type(route).__name__ == "_IncludedRouter" and hasattr(route, "original_router"):
                _simplify_operation_ids(route.original_router.routes)
            elif hasattr(route, "routes"):
                _simplify_operation_ids(route.routes)

    _simplify_operation_ids(app.routes)


def _validate_subscription_path(app: FastAPI) -> None:
    paths = [f"{path}/" for route in app.routes if (path := getattr(route, "path", None)) is not None]
    paths.append("/api/")
    if f"/{subscription_env_settings.path}/" in paths:
        raise ValueError(
            f"you can't use /{subscription_env_settings.path}/ as subscription path it reserved for {app.title}"
        )


def _register_nats_handlers(
    plan: Lifecycle,
    enable_router: bool,
    enable_settings: bool,
    ignore_host_messages: bool = False,
):
    """Register product messages when this application owns the runtime."""
    async def start_router():
        from app.nats.node_presence import receive_presence
        from app.nats.subscription_traffic import receive_traffic

        router.register_handler(MessageTopic.NODE_PRESENCE, receive_presence)
        router.register_handler(MessageTopic.SUBSCRIPTION_TRAFFIC, receive_traffic)
        if enable_settings:
            router.register_handler(MessageTopic.SETTING, handle_settings_message)
        if ignore_host_messages:
            router.register_handler(MessageTopic.HOST, _ignore_worker_sync_message)
        await router.start()

    if enable_router:
        plan.resource(start_router, router.stop)


def _register_scheduler_hooks(plan: Lifecycle):
    # APScheduler belongs to the scheduler role; autonomous Nodes use WSS.
    if not runtime_settings.role.runs_scheduler:
        return
    from app.scheduler_lifecycle import SchedulerLifecycle

    resource = SchedulerLifecycle()
    plan.resource(resource.start, resource.stop, phase=CleanupPhase.QUIESCE)


def _warn_deprecated_role():
    role = runtime_settings.role
    if not role.is_deprecated:
        return
    message = (
        f"ROLE={role.value} is deprecated and will be removed in WayLane 7.0.0. "
        "Use ROLE=all-in-one with NATS_ENABLED=1 and UVICORN_WORKERS>1 for multi-worker deployments."
    )
    warnings.warn(message, DeprecationWarning, stacklevel=2)
    logger.warning(message)


def _register_local_managers(plan: Lifecycle, *, panel: bool) -> None:
    from app.core_runtime.adapters.registry import init_core_manager, shutdown_core_manager
    from app.subscription_update_history.adapters.runtime import start_sub_update_flusher, stop_sub_update_flusher

    if panel:
        from app.host_rendering.adapters.runtime import initialize_hosts, shutdown_hosts

        plan.resource(init_core_manager, shutdown_core_manager)
        plan.resource(start_sub_update_flusher, stop_sub_update_flusher)
        plan.resource(initialize_hosts, shutdown_hosts)
    else:
        plan.resource(start_sub_update_flusher, stop_sub_update_flusher)
        plan.resource(init_core_manager, shutdown_core_manager)


def _configure_telemetry(plan: Lifecycle) -> None:
    # Direct OTLP runtime: start exporters only after Uvicorn config is active.
    # The browser sends diagnostics to an authenticated backend endpoint;
    # private OTLP credentials never enter the frontend bundle.
    from app.observability.runtime import configure_direct_otlp, flush_and_shutdown_direct_otlp

    plan.resource(configure_direct_otlp, flush_and_shutdown_direct_otlp, phase=CleanupPhase.TELEMETRY)

def _configure_http_trace(app: FastAPI) -> None:
    @app.middleware("http")
    async def _safe_http_trace(request: Request, call_next):
        return await _trace_request(request, call_next)


async def _trace_request(request: Request, call_next):
    from opentelemetry import trace
    from opentelemetry.trace.status import Status, StatusCode

    method = request.method if request.method in ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD") else "OTHER"
    # Never record URLs, query strings or headers; they can contain credentials.
    tracer = trace.get_tracer(
        "waylane.runtime", tracer_provider=getattr(request.app.state, "direct_otlp_tracer_provider", None),
    )
    with tracer.start_as_current_span(
        "http.server.request", record_exception=False, set_status_on_exception=False
    ) as span:
        span.set_attribute("http.request.method", method)
        try:
            response = await call_next(request)
        except Exception:
            span.set_status(Status(StatusCode.ERROR))
            raise
        span.set_attribute("http.response.status_code", response.status_code)
        if response.status_code >= 500:
            span.set_status(Status(StatusCode.ERROR))
        return response


def _configure_private_subscription_responses(app: FastAPI) -> None:
    @app.middleware("http")
    async def _private_subscription_response(request: Request, call_next):
        """Never cache native bearer URL documents, previews, or token metadata."""
        response = await call_next(request)
        prefix = "/" + subscription_env_settings.path.strip("/") + "/"
        if (request.url.path.startswith(prefix) or "legacy_prefix" in request.path_params
                or request.url.path.startswith("/api/subscriptions/") and request.url.path.endswith(("/links", "/link"))):
            response.headers["Cache-Control"] = "no-store"
            response.headers["Referrer-Policy"] = "no-referrer"
            response.headers["X-Content-Type-Options"] = "nosniff"
            # Subscription URLs are bearer capabilities; they do not create
            # web-login sessions and must not issue browser cookies.
            if "set-cookie" in response.headers:
                del response.headers["set-cookie"]
        return response

def _configure_panel(app: FastAPI, plan: Lifecycle) -> None:
    if runtime_settings.role.runs_panel:
        import dashboard
        from app.db.panel_cache import panel_cache
        from app.management_mcp.adapters.transport_config import ManagementMcpSettings
        from app.release_inventory.adapters.runtime import inventories
        from app.routers import api_router
        from app.routers.management_approvals import capabilities, router as approval_router
        from app.routers.management_mcp import configure_management_mcp

        _register_local_managers(plan, panel=True)
        plan.resource(panel_cache.start, panel_cache.stop, phase=CleanupPhase.QUIESCE)
        plan.resource(inventories.start, inventories.stop, phase=CleanupPhase.QUIESCE)
        dashboard.setup_dashboard(app, register=plan.on_startup, register_shutdown=plan.on_shutdown)
        app.include_router(api_router)
        app.state.management_review_enabled = ManagementMcpSettings().enabled
        app.include_router(capabilities)
        configure_management_mcp(app)
        if app.state.management_review_enabled:
            app.include_router(approval_router)

def _configure_scheduler_rpc(plan: Lifecycle) -> None:
    if runtime_settings.role.runs_scheduler:
        from app.nats.scheduler_rpc import start_scheduler_rpc, stop_scheduler_rpc

        plan.resource(start_scheduler_rpc, stop_scheduler_rpc)

def _configure_application_lifespan(app: FastAPI, plan: Lifecycle) -> None:
    plan.on_startup(_validate_subscription_path)
    _configure_panel(app, plan)
    _configure_scheduler_rpc(plan)
    enable_router = runtime_settings.role.runs_panel or runtime_settings.role.runs_scheduler
    _register_nats_handlers(
        plan, enable_router, enable_router, not runtime_settings.role.runs_panel,
    )
    from app.notification_delivery.adapters.queue_manager import initialize_queues, shutdown_webhook_queue

    plan.on_startup(initialize_queues)
    _register_scheduler_hooks(plan)
    if not runtime_settings.role.runs_panel and runtime_settings.role.runs_scheduler:
        _register_local_managers(plan, panel=False)
    plan.on_shutdown(shutdown_webhook_queue, requires=initialize_queues)

def _configure_routes_and_startup(app: FastAPI, plan: Lifecycle) -> None:
    _use_route_names_as_operation_ids(app)
    document_core_service_keys(app)

    plan.on_startup(lambda: logger.info(f"WayLane v{__version__} ({runtime_settings.role.value})"))
    plan.on_startup(_log_database_pool_budget)

def _configure_exception_handlers(app: FastAPI) -> None:
    from app.operation.permissions import LimitExceeded, PermissionDenied

    app.add_exception_handler(RequestValidationError, validation_exception_handler)
    app.add_exception_handler(DBAPIError, database_operational_error_handler)
    app.add_exception_handler(PermissionDenied, permission_denied_handler)
    app.add_exception_handler(LimitExceeded, limit_exceeded_handler)


def validation_exception_handler(request: Request, exc: RequestValidationError):
    route = request.scope.get("route")
    if isinstance(route, APIRoute) and route.path.startswith("/api/management-approvals"):
        return JSONResponse(status_code=422, content={"detail": "Invalid approval request"})
    details = {}
    for error in exc.errors():
        details[error["loc"][-1]] = error.get("msg")
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content=jsonable_encoder({"detail": details}),
    )


async def permission_denied_handler(request: Request, exc):
    return JSONResponse(status_code=status.HTTP_403_FORBIDDEN, content={"detail": exc.detail})


async def limit_exceeded_handler(request: Request, exc):
    return JSONResponse(status_code=status.HTTP_400_BAD_REQUEST, content={"detail": exc.detail})


def _new_fastapi_app(plan: Lifecycle) -> FastAPI:
    return FastAPI(
        title="WayLane API",
        description="Unified GUI Censorship Resistant Solution",
        version=__version__,
        lifespan=plan.lifespan,
        openapi_url="/openapi.json" if runtime_settings.docs else None,
        docs_url=None,
    )


def create_app() -> FastAPI:
    # Fail fast before starting NATS handlers or queues.
    require_nats_if_multiworker(is_multi_worker())
    _warn_deprecated_role()
    plan = Lifecycle(process_exclusive=True)
    app = _new_fastapi_app(plan)
    app.state.lifecycle = plan
    _setup_swagger_ui(app)
    setup_middleware(app)
    _configure_telemetry(plan)
    _configure_http_trace(app)
    _configure_private_subscription_responses(app)
    _configure_application_lifespan(app, plan)
    _configure_routes_and_startup(app, plan)
    _configure_exception_handlers(app)
    return app
