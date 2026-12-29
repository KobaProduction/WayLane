import os
import socket
import sys
import warnings
from collections import Counter
from ipaddress import ip_address
from uuid import uuid4

import pytest
import pytest_asyncio
from pydantic import PydanticDeprecatedSince20
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool
from sqlalchemy.schema import CreateSchema, DropSchema

# Add the project root directory to the Python path
project_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, project_root)

from tests.database import _disposable_postgres_url, isolated_url

# API helpers and internal GetDB calls share a private database per worker.
os.environ["TEST_FROM"] = "local"
os.environ["DATABASE_URL"] = os.environ["SQLALCHEMY_DATABASE_URL"] = isolated_url()

# Override settings for tests
from config import auth_settings, runtime_settings, server_settings

runtime_settings.testing = True
runtime_settings.debug = True
server_settings.proxy_headers = True
server_settings.forwarded_allow_ips = "*"
auth_settings.sudoers["testadmin"] = "testadmin"


def pytest_addoption(parser):
    group = parser.getgroup("sharding")
    group.addoption("--shard-index", type=int, help="Zero based CI shard index")
    group.addoption("--shard-count", type=int, help="Number of independent CI shards")
    parser.addoption(
        "--require-postgres", action="store_true", help="Fail unless the disposable PostgreSQL fixture is configured"
    )
    parser.addoption("--backend-ci", action="store_true", help="Run the isolated, loopback-only backend suite")


def pytest_collection_modifyitems(config, items):
    index = config.getoption("--shard-index")
    count = config.getoption("--shard-count")
    if index is None and count is None:
        return
    if count is None or index is None or count < 1 or not 0 <= index < count:
        raise pytest.UsageError("Set --shard-index between 0 and --shard-count minus 1")

    # Keep tests from each file together and spread the largest files first.
    file_counts = Counter(item.path for item in items)
    assigned = {}
    loads = [0] * count
    for path, size in sorted(file_counts.items(), key=lambda entry: (-entry[1], str(entry[0]))):
        shard = min(range(count), key=lambda candidate: loads[candidate])
        assigned[path] = shard
        loads[shard] += size

    selected = [item for item in items if assigned[item.path] == index]
    deselected = [item for item in items if assigned[item.path] != index]
    config.hook.pytest_deselected(items=deselected)
    items[:] = selected


def pytest_configure(config):
    """Register test boundaries and require per-worker TimescaleDB for parallel API tests."""
    config.addinivalue_line("markers", "postgres: requires a disposable, loopback-only PostgreSQL test database")
    if config.getoption("--require-postgres"):
        _disposable_postgres_url(required=True)


@pytest.fixture
def postgres_disposable_url():
    """Use only the dedicated local CI connection for explicit DB-clone rehearsals."""
    return _disposable_postgres_url()


@pytest_asyncio.fixture
async def postgres_engine():
    """Give each test an empty private schema and never use the application's database settings."""
    url = _disposable_postgres_url()
    schema = f"waylane_test_{uuid4().hex}"
    control = create_async_engine(url, poolclass=NullPool)
    try:
        async with control.begin() as conn:
            await conn.execute(CreateSchema(schema))
        engine = create_async_engine(
            url, poolclass=NullPool, connect_args={"server_settings": {"search_path": f"{schema},public"}}
        )
        try:
            yield engine
        finally:
            await engine.dispose()
            async with control.begin() as conn:
                await conn.execute(DropSchema(schema, cascade=True))
    finally:
        await control.dispose()


@pytest.fixture
def postgres_sessions(postgres_engine):
    return async_sessionmaker(postgres_engine, expire_on_commit=False)


def _require_loopback(host):
    if host in (None, "localhost", b"localhost"):
        return
    try:
        loopback = ip_address(host.decode() if isinstance(host, bytes) else host).is_loopback
    except ValueError:
        loopback = False
    if not loopback:
        raise AssertionError("Backend CI may only connect to a loopback test service")


@pytest.fixture(autouse=True)
def backend_ci_network(request, monkeypatch):
    if not request.config.getoption("--backend-ci"):
        return
    real_getaddrinfo = socket.getaddrinfo
    real_connect = socket.socket.connect
    real_connect_ex = socket.socket.connect_ex
    real_sendto = socket.socket.sendto

    def getaddrinfo(host, *args, **kwargs):
        _require_loopback(host)
        return real_getaddrinfo(host, *args, **kwargs)

    def connect(peer, address):
        if peer.family in (socket.AF_INET, socket.AF_INET6):
            _require_loopback(address[0])
        return real_connect(peer, address)

    def connect_ex(peer, address):
        if peer.family in (socket.AF_INET, socket.AF_INET6):
            _require_loopback(address[0])
        return real_connect_ex(peer, address)

    def sendto(peer, data, *args):
        if peer.family in (socket.AF_INET, socket.AF_INET6) and args:
            _require_loopback(args[-1][0])
        return real_sendto(peer, data, *args)

    monkeypatch.setattr(socket, "getaddrinfo", getaddrinfo)
    monkeypatch.setattr(socket.socket, "connect", connect)
    monkeypatch.setattr(socket.socket, "connect_ex", connect_ex)
    monkeypatch.setattr(socket.socket, "sendto", sendto)


# Filter out all warnings
@pytest.fixture(autouse=True)
def ignore_all_warnings():
    warnings.filterwarnings("ignore")
    warnings.filterwarnings("ignore", category=DeprecationWarning)
    warnings.filterwarnings("ignore", category=PydanticDeprecatedSince20)
    warnings.filterwarnings("ignore", category=UserWarning)
    warnings.filterwarnings("ignore", category=FutureWarning)
    warnings.filterwarnings("ignore", category=RuntimeWarning)
