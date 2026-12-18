"""Both principal readers report the same optional subscription metrics."""

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.admin_access.adapters.principal_metrics import PrincipalMetrics, project_principal, read_principal_metrics
from app.admin_access.adapters.sessions import SQLSessionDirectory
from app.db.base import Base
from app.db.models import Admin, AdminRole, AdminUsageLogs, Subscription


@pytest.mark.asyncio
async def test_optional_principal_metrics_are_account_scoped(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'principals.db'}")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            role = AdminRole(name="fixture role")
            db.add(role)
            await db.flush()
            first = Admin(username="fixture-first", hashed_password="fixture-only", role_id=role.id, used_traffic=5)
            other = Admin(username="fixture-other", hashed_password="fixture-only", role_id=role.id)
            db.add_all([first, other])
            await db.flush()
            db.add_all([Subscription(admin_id=first.id), Subscription(admin_id=first.id)])
            db.add_all([AdminUsageLogs(admin_id=first.id, used_traffic_at_reset=13),
                        AdminUsageLogs(admin_id=other.id, used_traffic_at_reset=99)])
            await db.commit()
            directory = SQLSessionDirectory(db, with_metrics=True, accepts=lambda _: True, environment=lambda _: None)
            by_id = await directory.by_id(first.id)
            by_name = await directory.by_username(first.username)
            assert by_id.metrics == by_name.metrics == await read_principal_metrics(db, first.id) == PrincipalMetrics(2, 13)
            details = directory.view(by_id)
            projected = project_principal(first, by_name.metrics)
            assert details.total_users == projected.total_users == 2
            assert details.lifetime_used_traffic == projected.lifetime_used_traffic == 18
            assert project_principal(first).lifetime_used_traffic is None
            assert await read_principal_metrics(db, other.id) == PrincipalMetrics(0, 99)
    finally:
        await engine.dispose()
