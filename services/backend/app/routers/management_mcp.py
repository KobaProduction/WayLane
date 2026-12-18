"""Authenticated MCP Streamable HTTP, separate from panel cookie/password/API-key auth."""

import json
from collections.abc import Iterable
from contextlib import asynccontextmanager

import httpx
import mcp_types as types
from anyio import fail_after
from fastapi import FastAPI
from mcp.server import Server
from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.settings import AuthSettings
from mcp.server.transport_security import TransportSecuritySettings
from pydantic import BaseModel, ValidationError
from starlette.datastructures import MutableHeaders
from starlette.routing import Route

from app.management_mcp.adapters.introspection import IntrospectionVerifier
from app.management_mcp.adapters.tool_spec import ToolSpec
from app.management_mcp.adapters.transport_config import CONNECT_SCOPE, MCP_PATH, METADATA_PATH, ManagementMcpSettings
from app.management_mcp.domain.access import AccessDenied, Principal, ToolRejected


def current_principal() -> Principal:
    token = get_access_token()
    issuer = (token.claims or {}).get("iss") if token else None
    if not token or not token.subject or not issuer or CONNECT_SCOPE not in token.scopes:
        raise AccessDenied("Verified MCP credentials required")
    return Principal(issuer, token.subject, token.client_id, frozenset(token.scopes))


def tool_description(spec: ToolSpec) -> types.Tool:
    return types.Tool(
        name=spec.name,
        description=spec.description,
        inputSchema=spec.arguments.model_json_schema(),
        annotations=types.ToolAnnotations(readOnlyHint=spec.read_only, destructiveHint=False, openWorldHint=False),
    )


def tool_error(code: str) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(type="text", text=code)], isError=True)


def tool_result(value: BaseModel | dict) -> types.CallToolResult:
    result = value.model_dump(mode="json") if isinstance(value, BaseModel) else value
    encoded = json.dumps(result, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    if len(encoded) > 65536:
        return tool_error("result_too_large")
    return types.CallToolResult(content=[types.TextContent(type="text", text=encoded)], structuredContent=result)


class ToolDispatcher:
    def __init__(self, tools: Iterable[ToolSpec]):
        specs = tuple(tools)
        self.tools = {spec.name: spec for spec in specs}
        if len(specs) != len(self.tools):
            raise ValueError("Duplicate management MCP tool name")

    async def list_tools(self, _ctx, _params) -> types.ListToolsResult:
        principal = current_principal()
        return types.ListToolsResult(
            tools=[tool_description(spec) for spec in self.tools.values() if spec.visible_to(principal)]
        )

    async def call_tool(self, _ctx, request: types.CallToolRequestParams) -> types.CallToolResult:
        try:
            principal = current_principal()
            spec = self.tools.get(request.name)
            if spec is None or not spec.visible_to(principal):
                raise AccessDenied("No such tool for this grant")
            arguments = spec.arguments.model_validate(request.arguments or {})
            with fail_after(12):
                return tool_result(await spec.invoke(principal, arguments))
        except AccessDenied:
            return tool_error("not_authorized")
        except ValidationError:
            return tool_error("invalid_arguments")
        except ToolRejected as exc:
            return tool_error(exc.code)
        except Exception:
            # Adapters audit sanitized resource/outcome. Never return raw SDK/provider/DB errors or request bodies.
            return tool_error("operation_failed")


def transport_security(resource) -> TransportSecuritySettings:
    host = resource.host
    authority = f"{host}:{resource.port}"
    allowed_hosts = [authority, host] if resource.port == 443 else [authority]
    return TransportSecuritySettings(
        allowed_hosts=allowed_hosts,
        allowed_origins=[str(resource).removesuffix(MCP_PATH)],
    )


def protected_transport(settings: ManagementMcpSettings, specs: Iterable[ToolSpec], verifier: IntrospectionVerifier):
    dispatcher = ToolDispatcher(specs)
    server = Server("WayLane Management", on_list_tools=dispatcher.list_tools, on_call_tool=dispatcher.call_tool)
    auth = AuthSettings(
        issuer_url=settings.issuer_url,
        resource_server_url=settings.resource_url,
        required_scopes=[CONNECT_SCOPE],
        validate_token_resource=True,
    )
    return server.streamable_http_app(
        streamable_http_path=MCP_PATH,
        stateless_http=True,
        json_response=True,
        auth=auth,
        token_verifier=verifier,
        transport_security=transport_security(settings.resource_url),
        max_request_body_size=65536,
    )


class UncachedMcp:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        async def send_private(message):
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)["Cache-Control"] = "no-store"
            await send(message)

        await self.app(scope, receive, send_private)


def confidential_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        timeout=4, follow_redirects=False, trust_env=False, limits=httpx.Limits(max_connections=16)
    )


def install_management_mcp(
    app: FastAPI,
    settings: ManagementMcpSettings,
    tools: Iterable[ToolSpec],
    *,
    introspection_client: httpx.AsyncClient | None = None,
) -> None:
    if not settings.enabled:
        return
    client = introspection_client if introspection_client is not None else confidential_client()
    transport = protected_transport(settings, tools, IntrospectionVerifier(client, settings))
    parent_lifespan = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(owner):
        async with parent_lifespan(owner) as state, client, transport.router.lifespan_context(transport):
            yield state

    app.router.lifespan_context = lifespan
    app.router.routes.insert(0, Route(METADATA_PATH, transport, name="waylane-mcp-resource-metadata"))
    app.router.routes.insert(0, Route(MCP_PATH, UncachedMcp(transport), name="waylane-management-mcp"))


def configure_management_mcp(app: FastAPI) -> None:
    settings = ManagementMcpSettings()
    if not settings.enabled:
        return
    from app.management_mcp.adapters.change_tools import change_tools
    from app.management_mcp.adapters.inspection_tools import inspection_tools
    from app.management_mcp.adapters.render_diagnostic import render_tools

    install_management_mcp(app, settings, (*inspection_tools(), *render_tools(), *change_tools()))
