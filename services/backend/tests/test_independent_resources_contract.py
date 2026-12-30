"""Git-owned independent WayLane resources for one isolated Coolify environment.

These checks verify SOURCE only; actual Coolify parsing, Shared variable
resolution, network membership and live resource isolation require acceptance.
"""

import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[3]


def compose(path: str) -> dict:
    return yaml.safe_load((ROOT / path).read_text())


def test_postgres_and_valkey_are_independent_and_never_host_published():
    base = compose("deploy/dependencies/docker-compose.yaml")
    adapter = compose("deploy/dependencies/docker-compose.coolify.yaml")
    assert set(base["services"]) == {"waylane-postgres", "waylane-pgbouncer", "waylane-valkey"}
    assert set(adapter["services"]) == {"waylane-postgres", "waylane-pgbouncer", "waylane-valkey"}
    service = base["services"]["waylane-postgres"]
    assert service["image"].startswith("timescale/timescaledb:2.32.3-pg17@sha256:")
    assert service["environment"] == {
        "POSTGRES_USER": "${POSTGRES_USERNAME:-waylane}",
        "POSTGRES_PASSWORD": "${POSTGRES_PASSWORD:?}",
        "POSTGRES_DB": "${POSTGRES_DATABASE:-waylane}",
    }
    assert service["volumes"] == ["postgres-data:/var/lib/postgresql/data"]
    assert service["expose"] == ["5432"] and "ports" not in service
    assert set(base["volumes"]) == set(adapter["volumes"]) == {"postgres-data", "valkey-data"}
    assert "healthcheck" in service
    assert adapter["services"]["waylane-postgres"]["extends"] == {
        "file": "docker-compose.yaml",
        "service": "waylane-postgres",
    }
    assert adapter["services"]["waylane-postgres"]["environment"] == service["environment"]
    assert "x-watch-path-coolify" not in adapter
    assert service["shm_size"] == "${PG_SHM_SIZE:-1gb}"
    pool = base["services"]["waylane-pgbouncer"]
    assert pool["depends_on"]["waylane-postgres"]["condition"] == "service_healthy"
    assert pool["expose"] == ["6432"] and "ports" not in pool
    env = pool["environment"]
    assert env == adapter["services"]["waylane-pgbouncer"]["environment"]
    assert env["DB_HOST"] == "waylane-postgres"
    assert env["DB_PASSWORD"] == service["environment"]["POSTGRES_PASSWORD"]
    assert env["DB_USER"] == service["environment"]["POSTGRES_USER"]
    assert env["DB_NAME"] == service["environment"]["POSTGRES_DB"]
    assert env["AUTH_TYPE"] == "scram-sha-256"
    assert env["POOL_MODE"] == "transaction"
    assert int(env["MAX_PREPARED_STATEMENTS"]) > 0
    cache = base["services"]["waylane-valkey"]
    assert cache["image"] == "valkey/valkey:8.1-alpine"
    assert cache["volumes"] == ["valkey-data:/data"]
    assert cache["expose"] == ["6379"] and "ports" not in cache
    assert cache["environment"] == {"VALKEYCLI_AUTH": "${WAYLANE_VALKEY_PASSWORD:?}"}
    assert adapter["services"]["waylane-valkey"]["extends"]["service"] == "waylane-valkey"
    assert adapter["services"]["waylane-valkey"]["environment"] == cache["environment"]
    assert "healthcheck" in cache


def test_applications_are_independent_without_parser_watch_hints():
    backend = compose("services/backend/docker-compose.coolify.yaml")
    frontend = compose("services/frontend/docker-compose.coolify.yaml")
    dependencies = compose("deploy/dependencies/docker-compose.coolify.yaml")
    # Auto-deploy strategy is owned by Coolify: dependencies remain manual,
    # while application changes may trigger without restricted file paths.
    assert all("x-watch-path-coolify" not in c for c in (dependencies, backend, frontend))
    assert set(backend["services"]) == {"waylane-api"}
    assert set(frontend["services"]) == {"frontend"}
    assert all("ports" not in s for c in (dependencies, backend, frontend) for s in c["services"].values())


def test_backend_secret_boundaries_and_otlp_contract():
    b = compose("services/backend/docker-compose.coolify.yaml")
    env = b["services"]["waylane-api"]["environment"]
    assert env["WAYLANE_VALKEY_HOST"] == "waylane-valkey"
    assert env["WAYLANE_VALKEY_PASSWORD"] == "${WAYLANE_VALKEY_PASSWORD:-}"
    assert env["POSTGRES_PASSWORD"] == "${POSTGRES_PASSWORD:?}"
    assert env["WAYLANE_TLS_SECRET_KEY"] == "${WAYLANE_TLS_SECRET_KEY:?}"
    assert env["OTEL_ENDPOINT"] == "${OTEL_ENDPOINT:?}"
    assert env["OTEL_BEARER_TOKEN"] == "${OTEL_BEARER_TOKEN:?}"
    assert "SQLALCHEMY_DATABASE_URL" not in env
    assert "SERVICE_URL_WAYLANE_API_8000" not in env
    f = compose("services/frontend/docker-compose.coolify.yaml")
    assert f["services"]["frontend"]["environment"] == {"SERVICE_URL_FRONTEND_8080": "/"}
    assert "OTEL_BEARER_TOKEN" not in repr(f)
    assert "VALKEY" not in repr(f)
    assert "POSTGRES_PASSWORD" not in repr(f)
    assert "WAYLANE_TLS_SECRET_KEY" not in repr(f)


def test_frontend_same_origin_api_and_node_wss_proxy():
    conf = (ROOT / "services/frontend/deploy/nginx.bundled.conf").read_text()
    assert "location /api/" in conf
    assert "resolver 127.0.0.11 valid=10s" in conf
    assert "set $waylane_api_upstream waylane-api:8000;" in conf
    locations = re.findall(r"^    location ([^\n{]+) \{\n(.*?)^    \}", conf, re.MULTILINE | re.DOTALL)
    proxied = {location: body for location, body in locations if "proxy_pass " in body}
    mcp = r"~ ^/(?:mcp|\.well-known/oauth-protected-resource/mcp)$"
    assert set(proxied) == {"= /api/node-control/control/ws", "/api/", "/sub/", mcp}
    assert conf.count("proxy_pass ") == len(proxied)
    assert all("proxy_pass http://$waylane_api_upstream;" in body for body in proxied.values())
    assert "access_log off;" in proxied[mcp]
    assert 'add_header Cache-Control "no-store" always;' in proxied[mcp]
    ws = conf.split("location = /api/node-control/control/ws {", 1)[1].split("location /api/", 1)[0]
    assert "proxy_set_header Upgrade $http_upgrade;" in ws
    assert 'proxy_set_header Connection "upgrade";' in ws
    assert "access_log off;" in ws
    sub = conf.split("location /sub/ {", 1)[1].split("location = /index.html", 1)[0]
    assert "access_log off;" in sub
    assert "waylane-postgres" not in conf
    for nginx_config in (
        "services/frontend/deploy/nginx.conf",
        "services/frontend/deploy/nginx.bundled.conf",
    ):
        config = (ROOT / nginx_config).read_text()
        assert "access_log off;" in config
        assert "log_format waylane_json" not in config
        assert '"service.name"' not in config
        assert "/api/telemetry/browser" not in config
    reporter = (ROOT / "services/frontend/src/app/browser/browser-diagnostics.ts").read_text()
    assert "/api/telemetry/browser" in reporter
    assert "timeout: 3000" in reporter
    assert "retry: 0" in reporter
    boundary = (ROOT / "services/frontend/src/app/routing/error-boundary.tsx").read_text()
    assert "reportReactRenderFailure()" in boundary
    recovery = (ROOT / "services/frontend/src/app/browser/chunk-recovery.ts").read_text()
    assert "reportChunkLoadFailure()" in recovery


def test_node_resources_remain_separate_from_applications():
    for mode, credential in (("classic", "NODE_TOKEN"), ("discovery", "DISCOVERY_TOKEN")):
        node = compose(f"deploy/node/{mode}/docker-compose.coolify.yaml")
        assert set(node["services"]) == {"bootstrap", "agent"}
        assert "x-watch-path-coolify" not in node
        assert node["services"]["agent"]["environment"][credential] == f"${{{credential}:?}}"
        assert not {"DEV_ALLOW_HTTP", "AWG_EXPERIMENTAL_DEV", "WAYLANE_XRAY_STATS_READONLY"} & node["services"]["agent"]["environment"].keys()
        assert all("ports" not in service for service in node["services"].values())
        for unrelated in ("frontend", "waylane-api", "waylane-postgres"):
            assert unrelated not in node["services"]
