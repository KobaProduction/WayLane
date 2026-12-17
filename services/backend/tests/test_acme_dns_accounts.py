"""DNS account management keeps credentials write-only and preserves linked orders."""

import asyncio
from types import SimpleNamespace

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI, HTTPException
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.acme_issuance.adapters import dns as acme_dns
from app.db import Base
from app.db.acme import acme_dns_accounts, acme_orders
from app.routers import acme
from app.routers.authentication import get_current
from app.tls_material.adapters.vault import decrypt_private_key


def test_dns_account_lifecycle_and_permissions(monkeypatch, tmp_path):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'accounts.db'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    app = FastAPI()
    app.include_router(acme.router)
    actor = SimpleNamespace(is_owner=True)

    async def db_dependency():
        async with sessions() as db:
            yield db

    async def current():
        if actor is None:
            raise HTTPException(401, "Not authenticated")
        return actor

    app.dependency_overrides[acme.get_db] = db_dependency
    app.dependency_overrides[get_current] = current

    async def exercise():
        nonlocal actor
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            base = "/api/acme/dns-accounts"
            response = await client.post(base, json={"name": "  fixture  ", "dns_token": "fixture-dns-token",
                                                    "zone_token": "fixture-zone-token"})
            assert response.status_code == 201, response.text
            account = response.json()
            assert account["name"] == "fixture"
            assert account["dns_token_configured"] and account["zone_token_configured"]
            assert account["order_count"] == 0
            assert "fixture-dns-token" not in response.text and "encrypted_" not in response.text
            path = base + "/" + account["id"]
            async with sessions() as db:
                original = (await db.execute(select(acme_dns_accounts))).mappings().one()
                original_dns = original["encrypted_dns_token"]
                original_zone = original["encrypted_zone_token"]
                assert decrypt_private_key(original_dns) == "fixture-dns-token"
                await db.execute(insert(acme_orders).values(
                    id="linked-order", name="linked-order", dns_account_id=account["id"],
                    email="fixture@example.org", domains=["example.org"], environment="staging",
                    auto_renew=False, status="pending",
                ))
                await db.commit()
            response = await client.patch(path, json={"name": "Renamed"})
            assert response.status_code == 200 and response.json()["id"] == account["id"]
            assert response.json()["order_count"] == 1
            async with sessions() as db:
                row = (await db.execute(select(acme_dns_accounts))).mappings().one()
                assert row["encrypted_dns_token"] == original_dns
                assert row["encrypted_zone_token"] == original_zone
            response = await client.patch(path, json={"dns_token": "replacement-dns-token", "zone_token": None})
            assert response.status_code == 200
            assert response.json()["zone_token_configured"] is False
            async with sessions() as db:
                row = (await db.execute(select(acme_dns_accounts))).mappings().one()
                assert row["encrypted_zone_token"] is None
                assert decrypt_private_key(row["encrypted_dns_token"]) == "replacement-dns-token"
                assert await db.scalar(select(acme_orders.c.dns_account_id)) == account["id"]
            for body in ({}, {"name": " "}, {"dns_token": None}, {"dns_token": "short"},
                         {"dns_token": "fixture\nlinebreak"}, {"zone_token": ""}, {"provider": "other"}):
                assert (await client.patch(path, json=body)).status_code == 422, body
            assert (await client.delete(path)).status_code == 409
            duplicate = await client.post(base, json={"name": "Renamed", "dns_token": "another-fixture-token"})
            assert duplicate.status_code == 409
            assert (await client.patch(base + "/missing", json={"name": "Missing"})).status_code == 404
            assert (await client.delete(base + "/missing")).status_code == 404

            async def verify(dns, zone):
                assert dns == "replacement-dns-token" and zone is None
                return acme_dns.DNSAccountVerification(status="verified", dns_token_active=True,
                    zone_read=True, message="Fixture verified")
            monkeypatch.setattr(acme, "verify_cloudflare_account", verify)
            checked = await client.post(path + "/verify")
            assert checked.status_code == 200 and checked.json()["status"] == "verified"
            listing = await client.get(base)
            assert listing.json()[0]["order_count"] == 1
            assert "encrypted_" not in listing.text and "replacement-dns-token" not in listing.text
            actor = SimpleNamespace(is_owner=False)
            for method, url, kwargs in [
                ("GET", base, {}), ("PATCH", path, {"json": {"name": "Denied"}}),
                ("POST", path + "/verify", {}), ("DELETE", path, {}),
            ]:
                assert (await client.request(method, url, **kwargs)).status_code == 403
            actor = None
            assert (await client.get(base)).status_code == 401
            actor = SimpleNamespace(is_owner=True)
            unlinked = await client.post(base, json={"name": "Unused", "dns_token": "unused-fixture-token"})
            assert unlinked.status_code == 201
            assert (await client.delete(base + "/" + unlinked.json()["id"])).status_code == 204
            assert (await client.get(base)).json()[0]["name"] == "Renamed"
            # Running issuance cannot be deleted, and removing a stopped
            # order releases its account without implicitly removing TLS.
            async with sessions() as db:
                await db.execute(update(acme_orders).where(acme_orders.c.id == "linked-order").values(status="running"))
                await db.commit()
            order_path = "/api/acme/orders/linked-order"
            assert (await client.delete(order_path)).status_code == 409
            async with sessions() as db:
                await db.execute(update(acme_orders).where(acme_orders.c.id == "linked-order").values(status="error"))
                await db.commit()
            assert (await client.delete(order_path)).status_code == 204
            assert (await client.delete(order_path)).status_code == 404
            assert (await client.get(base)).json()[0]["order_count"] == 0
            assert (await client.delete(path)).status_code == 204
            assert (await client.get(base)).json() == []
        await engine.dispose()

    asyncio.run(exercise())


@pytest.mark.parametrize("scenario,expected", [
    ("success", "verified"), ("invalid", "failed"), ("no_zone", "failed"),
    ("timeout", "failed"), ("zone_denied", "failed"), ("malformed", "failed"),
])
def test_cloudflare_verification_is_read_only_and_sanitized(monkeypatch, scenario, expected):
    real_client = httpx.AsyncClient
    requests = []

    def handler(request):
        requests.append(request)
        assert request.method == "GET"
        assert request.url.host == "api.cloudflare.com"
        if scenario == "timeout":
            raise httpx.ReadTimeout("fixture private secret", request=request)
        if request.url.path.endswith("/user/tokens/verify"):
            assert request.headers["Authorization"] == "Bearer fixture-dns-token"
            if scenario == "invalid":
                return httpx.Response(403, json={"secret": "fixture-dns-token"})
            if scenario == "malformed":
                return httpx.Response(200, json=[])
            return httpx.Response(200, json={"success": True, "result": {"status": "active"}})
        assert request.url.path.endswith("/zones")
        assert request.headers["Authorization"] == "Bearer fixture-zone-token"
        if scenario == "zone_denied":
            return httpx.Response(403, json={"secret": "fixture-zone-token"})
        return httpx.Response(200, json={"success": True, "result": [] if scenario == "no_zone" else [{"name": "example.org"}]})

    monkeypatch.setattr(acme_dns.httpx, "AsyncClient",
                        lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw))
    result = asyncio.run(acme_dns.verify_cloudflare_account("fixture-dns-token", "fixture-zone-token"))
    assert result.status == expected
    assert "fixture" not in result.model_dump_json()
    assert len(requests) == (2 if scenario in ("success", "no_zone", "zone_denied") else 1)
