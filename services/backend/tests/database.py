"""Isolate each fixture in a disposable database, including public hypertables."""
import atexit
import os
from uuid import uuid4

import psycopg
import pytest
from psycopg import sql
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool


def _disposable_postgres_url(*, required=False):
    value = os.environ.get("WAYLANE_TEST_POSTGRES_DSN")
    if not value:
        if required:
            raise pytest.UsageError("PostgreSQL CI requires WAYLANE_TEST_POSTGRES_DSN")
        pytest.skip("Disposable PostgreSQL test database was not supplied")
    url = make_url(value)
    if (
        url.drivername != "postgresql+asyncpg"
        or url.host != "127.0.0.1"
        or not url.port
        or url.username != "waylane_ci"
        or url.database != "waylane_ci"
        or url.query
    ):
        raise pytest.UsageError("Use only the disposable loopback PostgreSQL database and user waylane_ci")
    return url


def _control():
    target = _disposable_postgres_url(required=True).set(drivername="postgresql")
    return psycopg.connect(target.render_as_string(hide_password=False), autocommit=True)


def _drop(name):
    with _control() as conn:
        conn.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(name)))


def isolated_url(*, sync=False):
    target = _disposable_postgres_url(required=True)
    name = f"wl_test_{uuid4().hex}"
    with _control() as conn:
        if not conn.execute("SELECT 1 FROM pg_extension WHERE extname='timescaledb'").fetchone():
            raise pytest.UsageError("Tests require TimescaleDB")
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
    atexit.register(_drop, name)
    database = target.set(database=name)
    with psycopg.connect(database.set(drivername="postgresql").render_as_string(hide_password=False),
                         autocommit=True) as conn:
        conn.execute("CREATE EXTENSION IF NOT EXISTS timescaledb")
    driver = "postgresql+psycopg" if sync else "postgresql+asyncpg"
    return database.set(drivername=driver).render_as_string(hide_password=False)

def isolated_engine():
    """Tests can cross event loops, so asyncpg connections cannot be pooled."""
    return create_async_engine(isolated_url(), poolclass=NullPool)
