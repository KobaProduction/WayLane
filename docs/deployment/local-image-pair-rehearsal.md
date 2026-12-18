# Local two-image ingress rehearsal

Run only as part of the final acceptance, on a dedicated, disposable Linux VM
with local Docker Engine, the Docker Compose plugin (including `!override`
and `!reset`), Git, Bash, and Python 3. Do not use a remote Docker context, a
Coolify host, or a workstation hosting other containers. No credential helper,
registry login, external Compose network, or deployed volume is needed.
Dockerfile builds may download their normal public dependencies; the running
containers have only the two project-local, internal networks.

This is a recipe, not an acceptance receipt. It exercises both images from
one exact source commit through the same local ingress. Neither a normal
response from the legacy all-in-one frontend nor passing this fixture proves
the independent DEV deployment hooks, a live database, or Node/Core traffic.

## 1. Stage only the exact committed source

From the repository in a fresh Bash shell, set `EXPECTED_SHA` to the final
full commit. Keep these variables in the same shell for the later steps.

```bash
set -euo pipefail
umask 077
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]]
[[ "$(git rev-parse --verify "$EXPECTED_SHA^{commit}")" == "$EXPECTED_SHA" ]]
fixture=$(python3 -I -c 'from uuid import uuid4; print("wlpair_" + uuid4().hex)')
work=$(mktemp -d /tmp/waylane-pair.XXXXXXXX)
mkdir "$work/source" "$work/docker"
git archive --format=tar "$EXPECTED_SHA" | tar -xf - -C "$work/source"
repo="$work/source"
tls_key=$(python3 -I -c 'import base64, secrets; print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode())')
cat > "$work/fixture.env" <<EOF
SOURCE_COMMIT=$EXPECTED_SHA
POSTGRES_USERNAME=wl_fixture
POSTGRES_DATABASE=wl_fixture
POSTGRES_PASSWORD=synthetic_$fixture
FIXTURE_TLS_KEY=$tls_key
FIXTURE_ID=$fixture
OTEL_ENDPOINT=
OTEL_BEARER_TOKEN=
EOF
unset tls_key
local_docker=(env -i "PATH=/usr/local/bin:/usr/bin:/bin" "HOME=$work" \
  "DOCKER_CONFIG=$work/docker" docker --host unix:///var/run/docker.sock)
```

The archive does not contain the user's working-tree files. Docker runs with
an empty credential/config directory and the fixed local socket. Compose
below receives only the explicit synthetic env file, not any user `.env`.

## 2. Add the temporary fixture override and review the plan

The root all-in-one Compose file supplies the four services. Its ordinary
frontend mounts the legacy Nginx file, which is **not** the ingress under
test. Remove that mount in the fixture and bake the existing
`services/frontend/deploy/nginx.bundled.conf` into the frontend instead.
The existing project-local `waylane-api` alias is retained.

```bash
cat > "$work/fixture.yaml" <<'YAML'
x-fixture-labels: &fixture-labels
  io.waylane.local-rehearsal: ${FIXTURE_ID:?}
services:
  postgres:
    labels: *fixture-labels
  pgbouncer:
    labels: *fixture-labels
  backend:
    labels: *fixture-labels
    environment:
      UVICORN_HOST: "0.0.0.0"
      WAYLANE_MCP_ENABLED: "false"
      NATS_ENABLED: "false"
      WAYLANE_TLS_SECRET_KEY: ${FIXTURE_TLS_KEY:?}
  frontend:
    labels: *fixture-labels
    build:
      args:
        NGINX_CONFIG: deploy/nginx.bundled.conf
    ports: !override ["127.0.0.1::8080"]
    volumes: !reset []
networks:
  application:
    internal: true
    labels: *fixture-labels
  database:
    internal: true
    labels: *fixture-labels
volumes:
  postgres_data:
    labels: *fixture-labels
  backend_data:
    labels: *fixture-labels
YAML
compose=("${local_docker[@]}" compose --project-name "$fixture" \
  --project-directory "$repo" --env-file "$work/fixture.env" \
  -f "$repo/docker-compose.yaml" -f "$work/fixture.yaml")
"${compose[@]}" config --format json > "$work/plan.json"
```

Before starting anything, review the rendered plan without publishing it:

- Project name is exactly the generated `wlpair_…` name. Only `postgres`,
  `pgbouncer`, `backend`, and `frontend` are present. Both application
  build arguments `SOURCE_COMMIT` are the chosen SHA; the frontend also
  has `NGINX_CONFIG=deploy/nginx.bundled.conf` and `VITE_BASE_API=/`.
- Only frontend publishes a port, bound to `127.0.0.1`, target `8080`,
  with no fixed host port. No host mounts remain, including the canonical
  legacy Nginx bind; the only storage is the two project-owned named volumes.
- Only the database and application networks are present, each with
  `internal: true`, not external. Their names and the two volume names
  use the project prefix. Every service, network and volume carries
  `io.waylane.local-rehearsal=$fixture`. No shared aliases, external links,
  privileged services, host networking, or Docker socket mounts.
- Backend binds privately inside these networks. MCP and NATS are off;
  telemetry destination and token are empty. All database inputs are
  synthetic and resolve only to the project-local Postgres/PgBouncer.
- Before `up`, list the local VM's containers (including stopped ones),
  networks and volumes. No existing resource may have that project label
  or a name with that project prefix. If anything differs, stop.

## 3. Start, verify and retain the result

```bash
"${compose[@]}" up --detach --build --wait --wait-timeout 240
address=$("${compose[@]}" port frontend 8080)
[[ "$address" =~ ^127\.0\.0\.1:[1-9][0-9]{0,4}$ ]]
python3 -I "$repo/scripts/check-deployed-pair.py" "http://$address" \
  --backend "$EXPECTED_SHA" --frontend "$EXPECTED_SHA" --mcp-disabled-local
```

Accept only if both image identities match and the exact disabled MCP
resource and metadata checks pass through that ingress. Retain the expected
and observed SHAs, local project name, checks and outcomes. If the Docker
Engine does not make the dynamically published port on the internal network
reachable from loopback, record that the rehearsal is unverified. Do not add a
public binding, a live network, or a remote host as a fallback.

## 4. Remove only the fixture objects

On the same dedicated VM and local socket, list resource IDs separately using
`docker container ls -a`, `docker network ls`, and `docker volume ls` with
**both** label filters: `com.docker.compose.project=$fixture` and
`io.waylane.local-rehearsal=$fixture`. Before removing each ID, verify both
labels from a local inspect (container `Config.Labels`; network/volume
`Labels`). If a name conflicts or either label is not an exact match, stop
and do not remove it. Stop/remove the verified fixture containers first,
then remove the verified fixture networks and volumes by ID/name. Never
force removal or prune the daemon; leave the built images/cache alone.
Discard only this run's scratch directory after retaining the receipt.
