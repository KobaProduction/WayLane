from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import insert, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base, get_db
from app.db.acme import acme_dns_accounts, acme_orders
from app.routers import acme
from app.routers.authentication import get_current

_REQUEST = {
    "name": "  Test order  ",
    "dns_account_id": "dns",
    "email": " fixture@example.org ",
    "domains": [" EXAMPLE.ORG. ", "*.Example.ORG", "example.org"],
    "environment": "staging",
    "auto_renew": True,
}


@pytest.mark.asyncio
async def test_real_acme_orders_are_queued_only_after_commit_with_owner_and_redaction(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'acme-order-http.db'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    app = FastAPI()
    app.include_router(acme.router)
    actor = SimpleNamespace(is_owner=True)
    observed = []

    async def session():
        async with sessions() as db:
            yield db

    async def current():
        if actor is None:
            raise HTTPException(401, "Not authenticated")
        return actor

    async def fake_issue(order_id):
        async with sessions() as check:
            row = (await check.execute(select(acme_orders).where(acme_orders.c.id == order_id))).mappings().one()
            observed.append((row["id"], row["status"], row["auto_renew"]))

    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current] = current
    monkeypatch.setattr(acme, "issue_order", fake_issue)

    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            await db.execute(insert(acme_dns_accounts).values(
                id="dns", name="fixture-account", provider="cloudflare", encrypted_dns_token="test-ciphertext",
            ))
            await db.commit()

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://local") as http:
            prefix = "/api/acme"
            orders = prefix + "/orders"
            actor = SimpleNamespace(is_owner=False)
            assert (await http.post(orders, json=_REQUEST)).status_code == 403
            assert (await http.post(prefix + "/renew-due")).status_code == 403
            actor = None
            assert (await http.post(orders, json=_REQUEST)).status_code == 401
            actor = SimpleNamespace(is_owner=True)
            for patch, code, message in (
                ({"environment": "unknown"}, 422, "Choose staging or production"),
                ({"dns_account_id": "missing"}, 404, "Cloudflare DNS account not found"),
                ({"preset_id": "missing"}, 404, "TLS preset not found"),
            ):
                declined = await http.post(orders, json={**_REQUEST, **patch})
                assert declined.status_code == code and declined.json() == {"detail": message}
            assert observed == []

            created = await http.post(orders, json=_REQUEST)
            assert created.status_code == 202
            order = created.json()["id"]
            assert created.json() == {"id": order, "status": "pending"}
            assert observed == [(order, "pending", True)]
            duplicate = await http.post(orders, json=_REQUEST)
            assert duplicate.status_code == 409
            assert duplicate.json() == {"detail": "ACME order name or preset is already managed"}
            assert len(observed) == 1

            order_url = f"{orders}/{order}"
            detail = (await http.get(order_url)).json()
            assert detail["name"] == "Test order"
            assert detail["domains"] == ["example.org", "*.example.org"] and detail["email"] == "fixture@example.org"
            assert set(detail) == {
                "id", "name", "preset_id", "dns_account_id", "email", "domains", "environment",
                "auto_renew", "status", "last_error", "last_attempt_at", "next_renewal_at", "created_at",
            }
            disabled = await http.patch(order_url, json={"auto_renew": False})
            assert disabled.status_code == 200 and disabled.json() == {"id": order, "auto_renew": False}
            assert (await http.patch(orders + "/missing", json={"auto_renew": True})).status_code == 404
            assert (await http.post(orders + "/missing/renew")).status_code == 404
            renewed = await http.post(order_url + "/renew")
            assert renewed.status_code == 202 and renewed.json() == {"id": order, "status": "queued"}

            async def fake_due():
                return [order]

            monkeypatch.setattr(acme, "due_orders", fake_due)
            due = await http.post(prefix + "/renew-due")
            assert due.status_code == 202 and due.json() == {"queued": 1}
            assert observed == [(order, "pending", True), (order, "pending", False), (order, "pending", False)]
    finally:
        await engine.dispose()
