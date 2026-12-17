import asyncio

from cryptography.fernet import Fernet
from sqlalchemy import delete

from app.db.core_presets import core_preset_bindings, core_presets
from app.db.models import CoreConfig, core_editor_history
from app.routers import core_presets as routes
from tests.api import TestSession, client
from tests.api.helpers import auth_headers, unique_name
from tests.test_core_presets import core_example, sample_private


def test_core_preset_http_create_bind_rename_and_manual_never_returns_private_key(access_token, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    observations = []
    headers = auth_headers(access_token)
    endpoint = "/api/core-presets"
    preset_id = None

    async def observe(core, validated):
        observations.append(core.id)

    async def add_core():
        async with TestSession() as session:
            core = CoreConfig(name=unique_name("preset_target"), config=core_example())
            session.add(core)
            await session.commit()
            return core.id

    async def cleanup(core_id):
        async with TestSession() as session:
            await session.execute(delete(core_preset_bindings).where(core_preset_bindings.c.core_id == core_id))
            if preset_id:
                await session.execute(delete(core_presets).where(core_presets.c.id == preset_id))
            await session.execute(delete(core_editor_history).where(core_editor_history.c.xray_id == core_id))
            await session.execute(delete(CoreConfig).where(CoreConfig.id == core_id))
            await session.commit()

    monkeypatch.setattr(routes, "_refresh_core", observe)
    core_id = asyncio.run(add_core())
    key = sample_private()
    try:
        create = client.post(endpoint, headers=headers, json={
            "name": unique_name("reality_preset"), "kind": "reality", "data": {"private_key": key, "short_ids": ["aabb"]},
        })
        assert create.status_code == 201
        created = create.json()
        preset_id = created["id"]
        assert created["revision"] == 1
        assert set(created["data"]) == {"publicKey", "shortIds"}
        assert key not in create.text

        bound = client.post(f"{endpoint}/bindings", headers=headers, json={
            "core_id": core_id, "preset_id": preset_id, "inbound_tag": "reality-in",
        })
        assert bound.status_code == 200
        assert bound.json()["requires_node_apply"] is True
        assert key not in bound.text
        attached_delete = client.delete(f"{endpoint}/{preset_id}", headers=headers)
        assert attached_delete.status_code == 409

        renamed = client.patch(f"{endpoint}/{preset_id}/name", headers=headers, json={
            "name": unique_name("reality_renamed"), "expected_revision": 1,
        })
        assert renamed.status_code == 200
        assert renamed.json()["revision"] == 2
        assert renamed.json()["requires_node_apply"] is False
        stale = client.patch(f"{endpoint}/{preset_id}/name", headers=headers, json={
            "name": "stale", "expected_revision": 1,
        })
        assert stale.status_code == 409
        assert observations == [core_id]

        rotated_key = sample_private()
        rotated = client.put(f"{endpoint}/{preset_id}", headers=headers, json={
            "name": unique_name("reality_rotated"), "kind": "reality",
            "expected_revision": 2, "data": {"private_key": rotated_key, "short_ids": ["bbcc"]},
        })
        assert rotated.status_code == 200
        assert rotated.json()["affected_core_ids"] == [core_id]
        assert rotated.json()["requires_node_apply"] is True
        assert rotated_key not in rotated.text
        assert observations == [core_id, core_id]

        replacement = sample_private()
        manual = client.post(f"{endpoint}/bindings/reality/manual", headers=headers, json={
            "core_id": core_id, "inbound_tag": "reality-in", "private_key": replacement,
        })
        assert manual.status_code == 200
        assert manual.json() == {
            "core_id": core_id, "inbound_tag": "reality-in", "mode": "manual", "requires_node_apply": True,
        }
        assert replacement not in manual.text
        assert observations == [core_id, core_id, core_id]
        assert client.delete(f"{endpoint}/{preset_id}", headers=headers).status_code == 204
    finally:
        asyncio.run(cleanup(core_id))
