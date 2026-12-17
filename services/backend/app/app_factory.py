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
from app.settings import handle_settings_message
from app.subscription.client_templates import handle_client_template_message
from app.utils.logger import get_logger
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
    enable_client_templates: bool,
    ignore_host_messages: bool = False,
):
    """Register product messages when this application owns the runtime."""
    async def start_router():
        if enable_settings:
            router.register_handler(MessageTopic.SETTING, handle_settings_message)
        if enable_client_templates:
            router.register_handler(MessageTopic.CLIENT_TEMPLATE, handle_client_template_message)
        if ignore_host_messages:
            router.register_handler(MessageTopic.HOST, _ignore_worker_sync_message)
        await router.start()

    if enable_router:
        plan.resource(start_router, router.stop)


def _register_scheduler_hooks(plan: Lifecycle):
    # APScheduler is owned by the scheduler role; autonomous Nodes use WSS.
    if not runtime_settings.role.runs_scheduler:
        return

    import asyncio

    from apscheduler.schedulers.base import STATE_PAUSED

    from app._scheduler_instance import shutdown_preserving_jobs
    from app.jobs.send_notifications import send_pending_notifications_before_shutdown
    from app.nats.leader import (
        HEARTBEAT_INTERVAL,
        is_job_leader,
        needs_job_leader,
        remove_on_leadership_lost,
        set_on_leadership_lost,
        start_job_leader,
        stop_job_leader,
    )
    from app.scheduler import scheduler
    from app.scheduler_shutdown import cancel_until, drain_owned_webhooks, finish_until

    reclaim_task: dict[str, asyncio.Task | None] = {"task": None}
    shutdown_loss: asyncio.Event | None = None

    async def _resume_jobs_on_leadership_gained():
        if shutdown_loss is not None:
            return
        if scheduler.state == STATE_PAUSED:
            scheduler.resume()
        elif not scheduler.running:
            scheduler.start()

    async def _reclaim_leadership_loop():
        # start_job_leader = try_become_leader + heartbeat restart
        while True:
            await asyncio.sleep(HEARTBEAT_INTERVAL)
            if is_job_leader():
                return
            if await start_job_leader():
                await _resume_jobs_on_leadership_gained()
                return

    def _ensure_reclaim_task():
        if shutdown_loss is not None:
            return
        task = reclaim_task["task"]
        if task is not None and not task.done():
            return
        reclaim_task["task"] = asyncio.create_task(_reclaim_leadership_loop())

    async def _cancel_reclaim_task(deadline: float):
        task = reclaim_task["task"]
        reclaim_task["task"] = None
        if task is not None:
            await cancel_until(task, deadline, "Scheduler leadership reclaim")

    async def _pause_jobs_on_leadership_lost():
        if scheduler.running and scheduler.state != STATE_PAUSED:
            scheduler.pause()
        if shutdown_loss is not None:
            shutdown_loss.set()
        else:
            _ensure_reclaim_task()

    async def _start_scheduler_if_leader():
        set_on_leadership_lost(_pause_jobs_on_leadership_lost)
        if await start_job_leader():
            scheduler.start()
        elif needs_job_leader():
            _ensure_reclaim_task()

    async def _stop_scheduler_and_leader(*, lifespan_ready: bool = False):
        nonlocal shutdown_loss
        shutdown_loss = asyncio.Event()
        now = asyncio.get_running_loop().time()
        deadline = now + 10.0
        try:
            if scheduler.running and scheduler.state != STATE_PAUSED:
                scheduler.pause()
            await _cancel_reclaim_task(now + 0.5)
            settled = await shutdown_preserving_jobs(now + 5.0)
            if settled and lifespan_ready:
                await drain_owned_webhooks(
                    send_pending_notifications_before_shutdown, owns_lease=is_job_leader,
                    leadership_lost=shutdown_loss, deadline=deadline - 1.0,
                )
        finally:
            remove_on_leadership_lost(_pause_jobs_on_leadership_lost)
            try:
                await finish_until(stop_job_leader, deadline, "Scheduler leadership release")
            finally:
                shutdown_loss = None

    plan.resource(_start_scheduler_if_leader, _stop_scheduler_and_leader, phase=CleanupPhase.QUIESCE)


def _register_jobs():
    if not runtime_settings.role.runs_scheduler:
        return
    from app import jobs  # noqa: F401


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
    from app.core.manager import init_core_manager, shutdown_core_manager
    from app.subscription.sub_update_buffer import start_sub_update_flusher, stop_sub_update_flusher

    if panel:
        from app.core.hosts import initialize_hosts, shutdown_hosts

        plan.resource(init_core_manager, shutdown_core_manager)
        plan.resource(start_sub_update_flusher, stop_sub_update_flusher)
        plan.resource(initialize_hosts, shutdown_hosts)
    else:
        plan.resource(start_sub_update_flusher, stop_sub_update_flusher)
        plan.resource(init_core_manager, shutdown_core_manager)


def create_app() -> FastAPI:
    # Fail fast before NATS handlers / queues register (covers all-in-one + UVICORN_WORKERS>1).
    require_nats_if_multiworker(is_multi_worker())

    _warn_deprecated_role()

    plan = Lifecycle(process_exclusive=True)
    app = FastAPI(
        title="WayLane API",
        description="Unified GUI Censorship Resistant Solution",
        version=__version__,
        lifespan=plan.lifespan,
        openapi_url="/openapi.json" if runtime_settings.docs else None,
        docs_url=None,
    )
    app.state.lifecycle = plan
    _setup_swagger_ui(app)

    setup_middleware(app)

    # Direct OTLP runtime: start exporters only after Uvicorn config is active.
    # The browser sends diagnostics to an authenticated backend endpoint;
    # private OTLP credentials never enter the frontend bundle.
    from app.observability.runtime import configure_direct_otlp, flush_and_shutdown_direct_otlp

    plan.resource(configure_direct_otlp, flush_and_shutdown_direct_otlp, phase=CleanupPhase.TELEMETRY)

    from opentelemetry import trace
    from opentelemetry.trace.status import Status, StatusCode

    @app.middleware("http")
    async def _safe_http_trace(request: Request, call_next):
        method = request.method if request.method in ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD") else "OTHER"
        # Never record request.url, request.path, query or header contents:
        # VPN subscription links may embed bearer-equivalent credentials.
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

    plan.on_startup(_validate_subscription_path)

    if runtime_settings.role.runs_panel:
        import dashboard
        from app.routers import api_router

        _register_local_managers(plan, panel=True)
        dashboard.setup_dashboard(app, register=plan.on_startup, register_shutdown=plan.on_shutdown)
        app.include_router(api_router)

    if runtime_settings.role.runs_scheduler:
        from app.nats.scheduler_rpc import start_scheduler_rpc, stop_scheduler_rpc

        plan.resource(start_scheduler_rpc, stop_scheduler_rpc)

    enable_router = runtime_settings.role.runs_panel or runtime_settings.role.runs_scheduler
    _register_nats_handlers(
        plan, enable_router, enable_router, enable_router, not runtime_settings.role.runs_panel,
    )
    from app.notification.queue_manager import initialize_queues, shutdown_webhook_queue

    plan.on_startup(initialize_queues)
    _register_scheduler_hooks(plan)
    _register_jobs()
    if not runtime_settings.role.runs_panel and runtime_settings.role.runs_scheduler:
        _register_local_managers(plan, panel=False)
    plan.on_shutdown(shutdown_webhook_queue, requires=initialize_queues)

    _use_route_names_as_operation_ids(app)
    document_core_service_keys(app)

    plan.on_startup(lambda: logger.info(f"WayLane v{__version__} ({runtime_settings.role.value})"))
    plan.on_startup(_log_database_pool_budget)

    @app.exception_handler(RequestValidationError)
    def validation_exception_handler(request: Request, exc: RequestValidationError):
        details = {}
        for error in exc.errors():
            details[error["loc"][-1]] = error.get("msg")
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content=jsonable_encoder({"detail": details}),
        )

    app.add_exception_handler(DBAPIError, database_operational_error_handler)

    from app.operation.permissions import LimitExceeded, PermissionDenied

    @app.exception_handler(PermissionDenied)
    async def permission_denied_handler(request: Request, exc: PermissionDenied):
        return JSONResponse(
            status_code=status.HTTP_403_FORBIDDEN,
            content={"detail": exc.detail},
        )

    @app.exception_handler(LimitExceeded)
    async def limit_exceeded_handler(request: Request, exc: LimitExceeded):
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={"detail": exc.detail},
        )

    return app
