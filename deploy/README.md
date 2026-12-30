# WayLane — independently updateable deployment resources

WayLane's application stack is split into independent Coolify Compose
resources. **Do not** use the all-in-one root Compose or legacy
`deploy/backend-postgres/` for this installation.

| Resource | Base directory | Compose location | Saved Coolify Watch Paths | Deployment policy |
| --- | --- | --- | --- | --- |
| **WayLane / Backend** | `/services/backend` | `/docker-compose.coolify.yaml` | `services/backend/**` | GitHub App → automatic on `main` push |
| **WayLane / Frontend** | `/services/frontend` | `/docker-compose.coolify.yaml` | `services/frontend/**` | GitHub App → automatic on `main` push |
| **WayLane / Dependencies** | `/deploy/dependencies` | `/docker-compose.coolify.yaml` | Not applicable while manual; future scope `deploy/dependencies/**` | **Manual only**; PostgreSQL and Valkey must not redeploy for app changes |
| **WayLane / Node** (server pilot) | `/deploy/node/discovery` | `/docker-compose.yaml` (Raw mode) | Not applicable while manual | **Manual only**; stable Agent, inner Node and VPN Core have independent lifecycles |

The resource named **WayLane / Dependencies** contains the single PostgreSQL
service `waylane-postgres`; it is not a second application runtime.
An isolated PostgreSQL lifecycle must never be tied to frontend/backend
source pushes. Keep Dependencies and Node/Agent strictly manual-only, even
when changing their source; a Watch Path is not a replacement for that gate.
Backend and Frontend use the organizational **`KobaProduction GitHub`**
source (`GitHub · KobaProduction`). Do not switch them back to the
personal-account `koba-coolify-github-deploy` source.
Their **persisted Coolify Watch Paths** are precisely the two globs above,
not empty. Both Docker build contexts, Dockerfiles, lockfiles, generic and
Coolify Compose entrypoints, and the bundled Nginx configuration are inside
their own service folders. `shared/contracts/**` is documentation, not a
source dependency in these builds. A change outside these folders must
not implicitly redeploy either application. `x-watch-path-coolify` in
Compose is documentation only and does not configure Coolify.

## Watch Paths — required Coolify operator checks

These are **Git-repository-relative globs**, with no leading slash. In Coolify
open **WayLane → development → the application → General → Build & deploy →
Watch paths**, enter the exact corresponding patterns in the matrix above
(one pattern per line), and **Save changes**. Open the resource again and
verify the persisted Watch paths; a Git comment, Compose `x-*` field, GitHub
Actions path filter or successful webhook does **not** set this field.
Also confirm **Advanced → Auto deploy → Deploy on push (webhooks)** for
Backend/Frontend, **Git Source → `koba-coolify-github-deploy`** on `main`,
and **Manual deployments only** for Dependencies and Node/Agent.

Before a new or moved Docker build input is committed, review the build
context, `COPY`/`ADD`, Compose entrypoint, generated source, local service
locks, and used shared packages. **Update the corresponding persisted Coolify
Watch Paths and this table first**, then publish the source change. A missing
input can leave an outdated live service; an empty Watch Paths field instead
triggers unrelated builds. Do not add a broad repository-wide `**` glob to
work around missing paths. All currently consumed Frontend and Backend build
inputs are already under their corresponding `services/<owner>/` folder.

For acceptance, publish separate *validated* commits touching only each
service folder and confirm that **only the matching application** gets an
automatic Coolify deployment. Confirm the other application, PostgreSQL and
Node/Agent receive **no new deployment**. Check the recorded commit SHA,
health and an actual HTTP/API consumer outcome; a working GitHub Actions
build alone does not establish the Coolify webhook or filter. Changing
Coolify's Watch Paths does **not** retroactively deploy earlier commits.

If a dependency-image, database bootstrap or Agent change is required, follow
its manual upgrade/rollback and backup acceptance process. Never enable
automatic Dependencies or Agent updates as a shortcut to apply that change.

Use the same approved Git ref for the backend/frontend/dependency resources.
A new Node requires a **panel-issued** invitation or Classic token, not a
randomly fabricated registration secret. Node runs a separate Compose
resource and does not share the API database volume. The **stable Agent**
owns rootless Docker and a replaceable internal Node container, which in
turn manages its sibling VPN Cores. The outer Compose has only bootstrap
and Agent; use the standalone [Node deployment guide](node/README.md).
The tambov Node is deployed, approved by a panel-issued Discovery
invitation (now revoked), and retains identity and WSS telemetry on restart.
Its named volumes are independent. New Nodes still require an authorized,
panel-issued enrollment path. A **loopback-only Xray SOCKS5 TCP test**
now passes through the Node-managed Core; this is not public VPN service.
Do not expose or assume working public VPN TCP/UDP traffic until
external client connectivity, routing and firewall rules are accepted.

## Dependency isolation

TimescaleDB on PostgreSQL 17 owns `postgres-data`. The API and scheduler use
`waylane-pgbouncer:6432` with transaction pooling and SCRAM. Alembic and
maintenance use `waylane-postgres:5432` directly. Both use the same credentials.
Deploy Dependencies first, verify the pool health check, then deploy Backend.
For an external panel, set `POSTGRES_HOST=waylane-pgbouncer`,
`POSTGRES_PORT=6432`, `POSTGRES_MIGRATION_HOST=waylane-postgres` and
`POSTGRES_MIGRATION_PORT=5432` on its isolated network.
The default client, pool and reserve limits are 600, 50 and 25.
PostgreSQL defaults to 400 connections, 512 MB shared buffers, 16 MB work memory
and 1 GB of shared memory. Adjust these budgets for the host if needed.

Valkey 8.1 owns `valkey-data` and serves
the shared Xray and BlazeCore inventories on `waylane-valkey:6379`. Set the
same protected `WAYLANE_VALKEY_PASSWORD` in Dependencies and Backend. Use a
different secret per environment. Both services stay on the private network.
The panel refreshes the inventories hourly and retains the last successful
listing for up to seven days. Install operations still check the upstream
release evidence. Without Valkey, the API can serve its in-memory inventory.
Backend must not start before PostgreSQL readiness and
successful schema migration. Separate Coolify resources do not support a
cross-resource `depends_on`; deploy and validate the dependency first.

Select the same **real predefined Docker network** for all three Coolify
resources and enable *Connect To Predefined Network* on each resource.
Verify that `waylane-pgbouncer:6432`, `waylane-postgres:5432` and `waylane-valkey:6379` respond from Backend and
`waylane-api:8000` resolves from Frontend, rather than assuming a
Destination label creates a network connection. Do not publish the database
or API host port. Only Frontend owns a Coolify-managed HTTP(S) route:
`SERVICE_URL_FRONTEND_8080`.

Frontend builds the existing `deploy/nginx.bundled.conf`, which proxies
`/api/`, subscription requests and binary WebSocket upgrades to the
independent `waylane-api` service. Frontend and Backend source changes
must not trigger a PostgreSQL redeploy; keep Dependencies manual.

## Secret ownership

At the intended **Environment Shared** scope provision these keys without
putting their values in Git or revealing them in logs:

- `WAYLANE_POSTGRES_PASSWORD` — used by resource
  `POSTGRES_PASSWORD={{environment.WAYLANE_POSTGRES_PASSWORD}}`
  on both PostgreSQL and Backend
- `WAYLANE_VALKEY_PASSWORD` — shared by Dependencies and Backend via
  `WAYLANE_VALKEY_PASSWORD={{environment.WAYLANE_VALKEY_PASSWORD}}`
- `WAYLANE_TLS_SECRET_KEY` — Fernet encryption for backend-held TLS keys and webhook signing secrets,
  referenced as `{{environment.WAYLANE_TLS_SECRET_KEY}}`

Both external Compose entrypoints require the same persistent `WAYLANE_TLS_SECRET_KEY`
at runtime. For signed PasarGuard imports, place the JSON export and its detached
binary signature (same name plus `.sig`) in the backend's `waylane-data` volume.
Set `WAYLANE_PASARGUARD_MIGRATIONS_FILE` to the container path under
`/var/lib/pasarguard/` and `WAYLANE_PASARGUARD_MIGRATION_PUBLIC_KEY` to the
trusted base64-encoded raw Ed25519 public key. Leave both unset to disable imports.

Use existing Team Shared `OTEL_ENDPOINT` and `OTEL_BEARER_TOKEN`
with `OTEL_ENDPOINT={{team.OTEL_ENDPOINT}}` and
`OTEL_BEARER_TOKEN={{team.OTEL_BEARER_TOKEN}}` **only after verifying
the keys exist**. The Backend maps these operator inputs to its internal
`OTLP_ENDPOINT` and `OTLP_BEARER_TOKEN` exporter configuration. Never
place the Bearer token in the frontend build or client bundle. Do not
generate parser `SERVICE_PASSWORD_*` credentials. Keep runtime-only secrets
out of image build arguments and read-only inspection surfaces.

PostgreSQL's database and user are both `waylane`. These are nonsecret,
stable topology defaults. Database password must be identical between
dependencies and Backend but the value must exist only once in the shared
scope. The Backend creates both runtime and migration DSNs internally using
`compose_db_entrypoint.py`.

## Administrator subscription integrations

Payment and device events default to off for each administrator. Global
destinations are not inherited. Configure endpoints and an individual signing
secret on the account after migration. Keep the existing TLS vault key stable.
The schema migration requests reconciliation for standalone subscriptions.

## Telemetry identity

Backend exports OpenTelemetry logs and traces directly to the configured
`OTEL_ENDPOINT`. The canonical resource identity is
`service.namespace=WayLane`, `service.name=backend`, and
`deployment.environment.name` matches the explicitly selected deployment.
The split Backend Compose requires `DEPLOYMENT_ENVIRONMENT` without a
default. In Coolify set the non-secret Environment Shared key
`DEPLOYMENT_ENVIRONMENT` to `development` or `production` according to the
environment, and set Backend Resource ENV
`DEPLOYMENT_ENVIRONMENT={{environment.DEPLOYMENT_ENVIRONMENT}}`
(Runtime enabled, Buildtime disabled). Source-controlled identity labels use
`OTEL_NAMESPACE` and `OTEL_SERVICE_NAME`; no secret value is embedded in
the image.
The runtime still recognizes the previous internal namespace/environment
keys for older deployment variants.

Frontend application diagnostics travel over same-origin HTTPS:
`browser → /api/telemetry/browser → private Backend → OTLP → SigNoz`.
The browser sends only an allowlisted event kind and a coarse route group;
it never sends raw messages, stacks, user identifiers, URLs or bearer values.
Backend authenticates each request, applies a per-admin rate limit and uses
its own protected OTLP credentials to export logs under
`service.namespace=WayLane`, `service.name=frontend`. Backend runtime logs
and traces remain under `WayLane/backend`. No collector, SDK exporter or
OTLP bearer is installed in the Frontend image.

Nginx is only the static UI server and reverse proxy; its access log is
disabled, and ordinary proxy errors stay on stderr for local diagnostics.
Nginx logs are **not** an application telemetry source. Unauthenticated
browser events are intentionally not submitted; initial login/owner
diagnostics require server-side observation until an admin authenticates.

## Local checks and CI boundaries

Pre-push reads the ref updates sent by Git. It selects affected services from
the workflow path filters (including shared contracts), then verifies the
actual outgoing commit. When that is not the clean checkout, it uses an
isolated temporary worktree. A new ref, or one whose received base is not
available locally, takes the conservative full owner checks. Disposable TimescaleDB suites, image builds and the Compose deployment smoke
remain separate CI checks; run the applicable local database suites before
integrating backend behavior changes.

## Deployment acceptance: verify the pair, not just health

DEV follows the two independent Watch Paths described above. GitHub CI does
not gate the Coolify webhook, and healthy containers can run different commits.
Record the expected full Git SHA of **each** resource from the change plan:
when just one owner's paths changed, the other component can legitimately
stay on its last accepted SHA. Check compatibility of both code/schema versions
that may briefly coexist, and do not accept unexpected drift or mixed clients.

The [Coolify Source commit availability setting](https://coolify.io/docs/applications/configuration/advanced)
must allow the predefined, non-secret **SOURCE_COMMIT** during build for each
active application. Verify it in the saved resource and generated build plan
during an authorized rollout; do not set a hand-entered fake commit. The
Compose files pass it as an optional Docker build argument. Tag builds pass the
GitHub SHA. Other local builds can leave it unset; a null revision is explicitly
unverified, not "latest." Neither endpoint reads arbitrary runtime variables.

Once both expected resources finish deploying:

1. Verify the parsed Compose, resource scopes and independent deployment logs.
2. Run `python scripts/check-deployed-pair.py https://dev.waylane.koba.nexus
   --backend <expected-backend-sha> --frontend <expected-frontend-sha>`.
   It checks the uncached JSON routes `/api/build-info` and
   `/waylane-build-info.json` over the same public ingress.
3. Separately verify HTTPS, health, authorized read-only API and representative
   panel reads using a scoped synthetic account. Do not copy tokens or dump
   private subscription bodies into receipts. Check WSS and test tunnel traffic
   only on explicitly authorized synthetic nodes.
4. Save both observed SHAs, CI results and consumer checks. Missing identity,
   stale cache, HTML fallback, authorization failure or differing expected SHA
   leaves deployment unverified; investigate rather than changing data.

## Rollout: paginated saved BlazeCore catalog

The new frontend requires the additive Backend route
`GET /api/core-configurations/blazecore/catalog-page`. The existing list
route and its callers remain unchanged. The new frontend does **not** retry
using the old eager catalog read if the paged route is missing.

For an explicitly authorized release, prefer Backend-first whenever an
independent deployment can be scheduled. One validated main update may let
the two DEV resources roll independently only if the release acceptance has
proved all mixed-version cases: missing, legacy-shaped or oversized page
responses show the catalog as unavailable with no rows, no stale cached
rows and no request to the old eager route. A valid bounded page must still
work. If that acceptance is missing or fails, keep the two commits in order
on the same branch and use the explicit Backend-first procedure:

1. Publish only through the Backend commit: the paged route, its tests and
   this runbook. Leave the existing frontend in place. Wait for the Backend
   checks and deployment, verify the expected Backend SHA, and read the paged
   route with a scoped synthetic account that has `cores.read`. Verify that
   the request succeeds with the expected page shape and that a request
   without that permission is rejected; do not record credentials or bodies.
2. Only then publish the frontend commit that consumes the route. Verify
   both expected versions and a read-only catalog interaction using the
   acceptance steps above. It is normal for the frontend and backend to
   report different expected commit SHAs after the two separate deployments.
3. If Backend verification fails, stop before frontend publication. If the
   frontend must be rolled back, restore the frontend first and keep the
   additive route available. The feature makes no schema change and needs no
   data rollback.

A deployment setup that cannot guarantee this order must wait for an approved
ordered rollout; a green build or healthy container alone is not enough.

## Schema-aware rollback and data continuity

- Before any schema promotion, take a consistent database backup containing
  the migration version and durable state. Verify it by restoring it to an
  isolated instance, not the live DSN. Record the current and target revisions.
  Keep historic revisions and test the application's normal startup, access
  checks and representative reads of subscriptions, usage, pending and decided
  MCP proposals, and outstanding device notifications on the restored copy.
- **No blind app rollback across a migration.** Backend startup runs
  `alembic upgrade head`. A historical image can fail before serving HTTP if
  the database already knows a newer revision (for example
  `ca8ca5f` only knows `e4ab9fc21d76`, not MCP's `1a6c837b572d`). In the
  current checkout, from `services/backend`, run
  `uv run --frozen python scripts/check_rollback_schema.py <recorded-db-revision>
  --migrations <trusted-candidate>/services/backend/app/db/migrations`.
  Point it to the actual candidate, including if that old checkout has no
  checker itself. The offline guard requires the same single Alembic head.
  Then rehearse against the restored backup: a match alone is not proof of
  data compatibility.
  Use the [isolated recovery rehearsal](schema-recovery-rehearsal.md).
- If the target image cannot run with the recorded schema, prefer a forward
  application fix built with the current migration bundle. A recovery image
  with old application behavior and current migrations also needs a tested
  compatibility plan. Restore through a separately approved data-recovery
  procedure only when necessary; no automatic downgrade, destructive collector,
  snapshot replacement or live database probe is part of app deployment.
- Keep retention policies explicit. MCP needs an audit window and lifecycle
  policy before separating active proposal quotas from stored decisions.
  Historical usage during node deletion must have a durable key and a defined
  retention/rollup policy (#34); do not promise recovery of already-erased
  counters. Device outbox retention must preserve event-ID deduplication
  across replay and must not silently erase outstanding notifications.
