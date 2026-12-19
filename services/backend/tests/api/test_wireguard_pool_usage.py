import asyncio

from sqlalchemy import select

from app.core_runtime.adapters.keypair import generate_wireguard_keypair
from app.db.crud.wireguard import get_subnet_usage
from app.db.models import WireGuardSubnet
from tests.api import TestSession, client
from tests.api.helpers import auth_headers, create_core, delete_core, unique_name
from tests.wireguard_fixtures import xray_wireguard


def test_wireguard_usage_preserves_legacy_slots_and_does_not_write_pools(access_token):
    private_key, _ = generate_wireguard_keypair()
    interface_name = unique_name("wg")
    core = create_core(
        access_token,
        config=xray_wireguard(interface_name, private_key, ["10.77.0.1/29", "fd77::1/125"], port=51820),
    )
    v4, v6 = "10.77.0.0/29", "fd77::/125"
    pool_state = {v4: (5, [3, 1, 7, 2, 0]), v6: (4, [3, 1, 7, 0])}

    async def pools(*, seed=False):
        async with TestSession() as session:
            rows = (
                await session.scalars(select(WireGuardSubnet).where(WireGuardSubnet.network.in_((v4, v6))))
            ).all()
            if seed:
                for row in rows:
                    row.next_offset, row.free_offsets = pool_state[row.network]
                await session.commit()
            return {row.network: (row.next_offset, row.free_offsets) for row in rows}

    try:
        assert asyncio.run(pools(seed=True)) == pool_state
        assert client.get("/api/wireguard/subnets", headers=auth_headers(access_token)).status_code == 404

        async def current_usage():
            async with TestSession() as session:
                return await get_subnet_usage(session)

        rows = [row for row in asyncio.run(current_usage()) if row["subnet"] in pool_state]
        assert rows == [
            {
                "subnet": v4,
                "interface_tags": [interface_name],
                "capacity": 5,
                "used": 1,
                "free": 4,
                "free_ips": ["10.77.0.2", "10.77.0.3", "10.77.0.5", "10.77.0.6"],
            },
            {
                "subnet": v6,
                "interface_tags": [interface_name],
                "capacity": 5,
                "used": 1,
                "free": 4,
                "free_ips": ["fd77::3", "fd77::4", "fd77::5", "fd77::6"],
            },
        ]
        assert asyncio.run(pools()) == pool_state
    finally:
        delete_core(access_token, core["id"])
