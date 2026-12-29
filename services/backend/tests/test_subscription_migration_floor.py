"""Only generations known to follow the last full revocation may be linked."""

from importlib import import_module
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from app.subscription.adapters import identity
from app.subscription.domain.feed_identity import signed_feed_code
from tests.database import isolated_url


@pytest.mark.asyncio
async def test_upgrade_fences_previously_revoked_urls_and_retains_current_generation(monkeypatch):
    migration = import_module("app.db.migrations.versions.ce8a4b032e21_link_migration_floor")
    with sa.create_engine(isolated_url(sync=True)).begin() as connection:
        connection.exec_driver_sql("CREATE TABLE subscriptions (access_generation BIGINT NOT NULL)")
        connection.exec_driver_sql("INSERT INTO subscriptions VALUES (1), (2)")
        with Operations.context(MigrationContext.configure(connection)):
            migration.upgrade()
        floors = connection.exec_driver_sql("SELECT migration_floor FROM subscriptions ORDER BY access_generation").scalars()
        assert list(floors) == [1, 2]
        floor = connection.exec_driver_sql("SELECT MAX(migration_floor) FROM subscriptions").scalar_one()
    monkeypatch.setattr(identity, "get_secret_key", AsyncMock(return_value="fixture"))
    # Old revocation kept the nonce. A later migration changed the public UUID.
    previous = uuid4()
    row = SimpleNamespace(access_generation=3, public_uuid=uuid4(), access_nonce=b"fixture", migration_floor=floor)
    for generation, expected in ((1, None), (2, 2)):
        token = f"{previous}." + signed_feed_code(previous, generation, row.access_nonce, "fixture")
        assert await identity.previous_token_generation(row, token) == expected
        assert await identity.previous_token_generation(row, token, issued=generation) == expected
