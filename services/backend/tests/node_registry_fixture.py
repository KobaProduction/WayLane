"""Disposable HTTP fixture for node catalog tests; no network sockets or production services."""

from contextlib import asynccontextmanager
from types import SimpleNamespace

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.db.base import Base, get_db
from app.routers.authentication import get_current
from app.routers.node_registry import node_control_router, node_registry_router
from tests.database import isolated_engine


@asynccontextmanager
async def node_http(tmp_path, *, extra_routers=(), actor=None):
    async with node_http_with_sessions(extra_routers=extra_routers, actor=actor) as (client, _):
        yield client


@asynccontextmanager
async def node_http_with_sessions(*, extra_routers=(), actor=None):
    engine = isolated_engine()
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    app = FastAPI()
    app.include_router(node_registry_router)
    app.include_router(node_control_router)
    for router in extra_routers:
        app.include_router(router)

    async def db():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = db
    app.dependency_overrides[get_current] = lambda: actor or SimpleNamespace(is_owner=True)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://fixture") as client:
            yield client, sessions
    finally:
        await engine.dispose()
