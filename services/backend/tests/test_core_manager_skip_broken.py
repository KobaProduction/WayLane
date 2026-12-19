from types import SimpleNamespace

import pytest

from app.core_runtime.adapters.keypair import generate_wireguard_keypair
from app.core_runtime.adapters.registry import CoreManager
from app.db.models import CoreType
from tests.wireguard_fixtures import xray_wireguard


@pytest.mark.asyncio
async def test_initialize_skips_broken_cores(monkeypatch):
    """An invalid or retired numeric config must not abort the Xray projection."""
    manager = CoreManager()

    private_key, _ = generate_wireguard_keypair()
    good = SimpleNamespace(
        id=1,
        name="ok",
        type=CoreType.xray,
        config=xray_wireguard("wg0", private_key, ["10.0.0.1/24"]),
        exclude_inbound_tags=set(),
        fallbacks_inbound_tags=set(),
    )
    broken = SimpleNamespace(
        id=2,
        name="broken",
        type=CoreType.wg,
        config={"interface_name": "", "private_key": "nope", "listen_port": 0, "address": []},
        exclude_inbound_tags=set(),
        fallbacks_inbound_tags=set(),
    )

    invalid = SimpleNamespace(id=3, name="invalid", type=CoreType.xray, config="wrong",
                              exclude_inbound_tags=set(), fallbacks_inbound_tags=set())

    async def fake_get_core_configs(db, query):
        return [good, broken, invalid], 3

    monkeypatch.setattr("app.core_runtime.adapters.registry.get_core_configs", fake_get_core_configs)
    monkeypatch.setattr("app.core_runtime.adapters.registry.router.register_handler", lambda *_: None)

    await manager.initialize(db=None)

    cores = await manager.get_cores()
    assert set(cores) == {1}
    assert 2 not in cores
