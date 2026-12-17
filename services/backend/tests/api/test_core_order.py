import asyncio

import pytest
from sqlalchemy import delete, select

from app.db.models import CoreConfig
from tests.api import TestSession, client
from tests.api.helpers import auth_headers, unique_name


@pytest.fixture
def reorder_core_ids(access_token):
    # Use isolated rows, with an intentional tie and nonconsecutive sort slots.
    async def create_rows() -> list[int]:
        async with TestSession() as session:
            rows = [
                CoreConfig(name=unique_name("core_order"), config={}, sort_order=slot)
                for slot in (7, 21, 21, 70)
            ]
            session.add_all(rows)
            await session.commit()
            return [row.id for row in rows]

    ids = asyncio.run(create_rows())
    try:
        yield ids
    finally:
        async def delete_rows():
            async with TestSession() as session:
                await session.execute(delete(CoreConfig).where(CoreConfig.id.in_(ids)))
                await session.commit()

        asyncio.run(delete_rows())


def _snapshot(ids: list[int]) -> dict[int, tuple[int, int]]:
    async def ordered_rows():
        async with TestSession() as session:
            result = await session.execute(
                select(CoreConfig.id, CoreConfig.sort_order, CoreConfig.revision).where(CoreConfig.id.in_(ids))
            )
            return {core_id: (slot, revision) for core_id, slot, revision in result.all()}

    return asyncio.run(ordered_rows())


def test_core_reorder_preserves_subset_slots_ties_and_rejects_bad_membership(access_token, reorder_core_ids):
    ids = reorder_core_ids
    first, second, untouched, last = ids
    headers = auth_headers(access_token)
    endpoint = "/api/cores/order"
    before = _snapshot(ids)

    response = client.put(endpoint, headers=headers, json={"ordered_ids": [last, first, second]})
    assert response.status_code == 204, response.text
    expected = {
        first: (21, before[first][1]),
        second: (70, before[second][1]),
        untouched: before[untouched],
        last: (7, before[last][1]),
    }
    assert _snapshot(ids) == expected

    response = client.put(endpoint, headers=headers, json={"ordered_ids": [untouched, first]})
    assert response.status_code == 204, response.text
    assert _snapshot(ids) == expected

    response = client.put(endpoint, headers=headers, json={"ordered_ids": [first, first]})
    assert response.status_code == 422, response.text
    assert _snapshot(ids) == expected

    response = client.put(endpoint, headers=headers, json={"ordered_ids": [last, max(ids) + 10_000_000]})
    assert response.status_code == 404, response.text
    assert response.json()["detail"] == "Core not found"
    assert _snapshot(ids) == expected
