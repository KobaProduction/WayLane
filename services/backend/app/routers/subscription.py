from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from starlette.routing import Match

from app.db import AsyncSession, get_db
from app.models.settings import Application
from app.models.stats import SubscriptionUsageStatsList
from app.models.subscription_models import SubscriptionAccessResponse
from app.operator_context.adapters import OperatorType
from app.request_observability.adapters import phase
from app.subscription.adapters.feed_response import SubscriptionRoute
from app.subscription.adapters.legacy import FeedLookup, feed_path
from app.subscription.adapters.public_feed import SubscriptionOperation
from config import subscription_env_settings

from .dependencies import get_subscription_headers, get_subscription_usage_query

router = APIRouter(route_class=SubscriptionRoute, tags=["Subscription"], prefix=f"/{subscription_env_settings.path}")
subscription_operator = SubscriptionOperation(operator_type=OperatorType.API, observe_phase=phase)


@router.get("", include_in_schema=False)
@router.get("/", include_in_schema=False)
async def missing_subscription_token():
    raise HTTPException(404, "Subscription not found")


@router.get("/{token}/")
@router.get("/{token}", include_in_schema=False)
async def user_subscription(
    request: Request,
    token: str,
    db: AsyncSession = Depends(get_db),
    user_agent: str = Header(default=""),
    accept_language: str = Header(default=""),
    headers=Depends(get_subscription_headers),
):
    """Provides a subscription link based on the user agent (Clash, V2Ray, etc.)."""
    return await subscription_operator.user_subscription(
        db,
        feed=FeedLookup(str(request.url), native="legacy_prefix" not in request.path_params),
        accept_language=accept_language,
        token=token,
        accept_header=request.headers.get("Accept", ""),
        user_agent=user_agent,
        ip=request.client.host if request.client else None,
        request_url=str(request.url),
        **headers.model_dump(),
    )


@router.head("/{token}/")
@router.head("/{token}", include_in_schema=False)
async def user_subscription_headers(
    request: Request,
    token: str,
    db: AsyncSession = Depends(get_db),
    user_agent: str = Header(default=""),
):
    """Provides subscription headers without response body."""
    response_headers = await subscription_operator.user_subscription_headers(
        db,
        token=token,
        accept_header=request.headers.get("Accept", ""),
        user_agent=user_agent,
        request_url=str(request.url),
    )
    return Response(headers=response_headers)


@router.get("/{token}/info", response_model=SubscriptionAccessResponse)
@router.get("/{token}/info/", response_model=SubscriptionAccessResponse, include_in_schema=False)
async def get_subscription_info(
    request: Request, token: str, db: AsyncSession = Depends(get_db),
    user_agent: str = Header(default=""),
):
    """Retrieves detailed information about the user's subscription."""
    user_data, response_headers = await subscription_operator.get_subscription_info(
        db, token=token, ip=request.client.host if request.client else None,
        user_agent=user_agent,
    )
    return JSONResponse(content=user_data.model_dump(mode="json"), headers=response_headers)


@router.get("/{token}/raw")
@router.get("/{token}/raw/", include_in_schema=False)
async def user_subscription_raw(
    request: Request, token: str, db: AsyncSession = Depends(get_db),
    user_agent: str = Header(default=""),
    headers=Depends(get_subscription_headers),
):
    return await subscription_operator.user_subscription_raw(
        db, token=token, request_url=str(request.url), user_agent=user_agent,
        ip=request.client.host if request.client else '', **headers.model_dump(),
    )


@router.get("/{token}/apps", response_model=list[Application])
@router.get("/{token}/apps/", response_model=list[Application], include_in_schema=False)
async def get_subscription_apps(
    request: Request,
    token: str,
    db: AsyncSession = Depends(get_db),
    user_agent: str = Header(default=""),
    headers=Depends(get_subscription_headers),
):
    """Get recommended applications without bypassing browser config admission."""
    return await subscription_operator.get_subscription_apps(
        db, token, user_agent=user_agent,
        ip=request.client.host if request.client else "",
        **headers.model_dump(),
    )


@router.get("/{token}/usage", response_model=SubscriptionUsageStatsList)
@router.get("/{token}/usage/", response_model=SubscriptionUsageStatsList, include_in_schema=False)
async def get_sub_user_usage(
    token: str,
    query=Depends(get_subscription_usage_query),
    db: AsyncSession = Depends(get_db),
    user_agent: str = Header(default=""),
):
    """Fetches the usage statistics for the user within a specified date range."""
    return await subscription_operator.get_subscription_usage(
        db, token=token, query=query, user_agent=user_agent,
    )


# Invalid feed URLs never resolve a subscription. Happ still needs an inert notice.
@router.get("/{token}/{suffix}/", include_in_schema=False)
@router.get("/{token}/{suffix}", include_in_schema=False)
async def invalid_subscription_path():
    raise HTTPException(404, "Subscription not found")


class LegacyRoute(SubscriptionRoute):
    """Only try legacy feed paths after all ordinary application routes."""

    def matches(self, scope):
        if scope["type"] != "http" or scope["method"] != "GET" or not feed_path(scope["path"]):
            return Match.NONE, {}
        return super().matches(scope)


legacy_router = APIRouter(route_class=LegacyRoute, include_in_schema=False)
for path in ("/{legacy_prefix:path}/{token}", "/{legacy_prefix:path}/{token}/"):
    legacy_router.add_api_route(path, user_subscription, methods=["GET"])
