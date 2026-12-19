# Backend architecture and migration ledger

WayLane remains a modular monolith. API routes, wire messages, authorization,
database schema and transaction ownership are public behavior; moving a rule
between layers must not change any of them.

## Direction

For a bounded context, use `app/<context>/{domain,application,ports,adapters}`.
A layer may be one module or a package. Do not create empty layers.

- **domain**: pure business rules and values; imports the standard library
  and its own context’s domain only.
- **ports**: contracts expressed in terms of domain values. No HTTP, ASGI,
  database sessions, vendor SDKs or concrete use cases.
- **application**: orchestrates the use case using domain and ports; never
  imports a transport, repository implementation or framework.
- **adapters**: implement ports and translate technical data/errors.
  HTTP routes, jobs, ORM/migrations and generated protocol code remain outer
  owners. Stable public entry points may delegate to a use case through an
  explicitly reviewed composition edge. Do not treat old entry points as
  blanket exemptions for new dependencies.
- Assemble inputs, collaborators and adapters at an outer boundary, not in
  the domain. Do not share concrete inner types across bounded contexts;
  exchange behavior through the consumer’s port.

Example: preparing a checked hot apply is an application decision;
SQL row locking and storage are an adapter; turning a conflict into HTTP
409 is transport behavior. Authorization, immutable receipt identity and
the transaction boundary must survive a refactor.

## What runs

From `services/backend` with Python 3.14:

```sh
python scripts/check_architecture.py
python tests/test_architecture_boundaries.py
./scripts/verify.sh
uv run --frozen --group dev python scripts/lint.py
```

The backend CI workflow already calls `scripts/verify.sh`, which now runs
the first two commands as well. The gate parses source with Python's AST;
it checks nested, type-only and relative imports, rejects dynamic import
indirection in inner layers, and prints source/target pairs on failure.
A real no-site-packages subprocess imports all migrated inner modules
(including both packages and single modules) without loading ORM, HTTP,
scheduler or app composition. Pure imports must stay cheap: importing
`app` must not construct its scheduler or register the service.

The configured lint command runs Ruff without applying fixes and checks each
maintained Python application function for cognitive complexity (maximum 15)
and physical body lines of code (maximum 20). Comments, blank lines, and
docstrings do not count as code; executable multiline expressions do. Source
with inline ignore markers still undergoes the function-quality check.
The staged hook uses the same policy with the actual staged bytes; backend CI
and pre-push check the full source scope.

Published Alembic revisions are history, not mutable runtime code. The exact
published main snapshot at `839607b50a8d1e285fc079e9ec044beec25dd596` accounts
for the 160 inherited migration files and 42 already-published WayLane
revisions. Lint verifies their archived bytes and does not apply the 15/20
limits to those versions; the limits still apply to environment/runner code
and every unpublished or new revision. Do not edit the manifests to quiet a
finding or move runtime code under the archive.

The import gate is not proof of good abstraction or runtime parity.
For each migrated use case, exercise its real outer entry point, preserve
error responses and authorization, and test transaction failure paths.
Keep the existing DB-backed HTTP and node-control tests; do not replace
them with the architecture checks.

## Remediation checks and ownership

Backend CI keeps the existing required regression modules and discovers every
test module added or changed since the audited backend base. The discovery
reference, original required set and fingerprints of untouched optional tests
are in `tests/ci-test-plan.json`; a new or edited test needs no workflow entry,
and the reference commit need not be present in a shallow checkout. The SQLite job shards the required offline
suite by file. The PostgreSQL 17 job requires the `postgres` marker and a
disposable loopback database, creating and disposing a distinct schema for
each test. It checks real transaction ordering separately from SQLite or
fake-port coverage; it never uses the application's database settings.

```sh
uv run --frozen --group dev python scripts/run_backend_tests.py --list
uv run --frozen --group dev python scripts/run_backend_tests.py
uv run --frozen --group dev python scripts/check_ruff_regressions.py
```

Set `TEST_FROM=local` and the same disposable SQLite URL in `DATABASE_URL`
and `SQLALCHEMY_DATABASE_URL` for local runs. Older untouched modules outside
the original required set remain available for explicit compatibility audits
via `run_backend_tests.py --all`. The external network probes and optional
protobuf compiler case retain their explicit prerequisites; the default CI
suite's in-process network allows loopback fixtures, not product endpoints.
With an explicitly provisioned disposable loopback PostgreSQL database and
user both named `waylane_ci`, set `WAYLANE_TEST_POSTGRES_DSN` and pass
`--postgres`; without that fixture the required PostgreSQL run fails.

Ruff runs with `--no-fix` and rejects new findings anywhere in the backend.
The audit snapshot records exact diagnostic keys and source-line fingerprints,
not a blanket exemption for a rule or file. Existing exception classes whose
translation is part of an API contract should not be changed just to silence
lint. Remove retired baseline entries after independent review; don't record
new findings to make the gate pass.

SQL readers must not import the router package to reuse column selectors.
Shared Xray assignment columns are owned by the database boundary and consumed
by both the operator read adapter and the locked write path. Both fresh-process
import orders are part of the smoke tests.

Each `create_app` now builds its own lifespan plan. The scheduler, NATS and
runtime managers are still process-owned: multiple app objects may be created
or run in sequence, but overlapping live lifespans fail before resource
acquisition. Startup and teardown effects are explicitly paired, partially
attempted starts are cleaned up, and one teardown failure cannot prevent
other releases. Registered scheduler jobs retain their trigger, next run and
limits across actual scheduler teardown. Debug dashboard children are paired
with their owning lifespan. The factory's instance plan does not mutate the
standalone compatibility decorator registry. Existing SDK-global telemetry
providers remain process-scoped, not independent per-app test resources.

## No dependency debt allowance

The former migration ledger was reduced from the 107 modules and 470 exact
edges recorded at `1ec3916` to an empty canonical baseline. Any real
unclassified runtime module, forbidden inward import, or nonempty canonical
baseline fails verification. Inert package markers are reported separately
from runtime code. Use `python scripts/check_architecture.py --inventory` to
diagnose an edge, not to regenerate an allowance.

The three exact legacy import bridges for frozen migrations may re-export only
their documented symbol(s). The checker validates their source shape; they
are not exemptions for live application code. HTTP/CLI DTO projection and
SQL/NATS/credentials belong to concrete adapters, not the domain.

## Ownership and sequence

1. **Subscription/access/account:** preserve UUID identity, admission stage
   order, ETags, response filters, event and retry semantics. Move access
   decisions and commands first; keep SQL CAS and HTTP formatting outside.
2. **Node and saved configuration:** isolate the checked apply/receipt and
   enrollment flows first; retain generation fences, replay handling, locking
   and binary WSS contracts. Then move the remainder of saved document CRUD,
   preset composition and node reconciliation in separately verifiable slices.
3. **Administrator identity and rights:** role lifecycle and delegated API-key
   issuance, modification, rotation, removal and queries now use the
   framework-free `admin_access` context. Concrete SQL CRUD owns opaque secret
   generation/hash/storage. Only issue and rotate return the existing one-time
   plaintext response; events, reads and notifications use the masked view.
   Single-account create, modify and delete use explicit policy and ports as
   well. Credentials remain in the SQL registration/patch adapter; a blocked
   write never sends its event. Account directory, usage and bulk management
   preserve owner scope, complete-selection checks and post-commit events.
   Login, passkeys and periodic rights reconciliation remain unchanged.
4. **Notifications, webhook dispatch and background jobs:** separate delivery
   decisions from queue, clock, retries, DB and HTTP dispatch. Test the order
   of commits and callbacks. Keep scheduler/telemetry infrastructure outside.
5. **Settings, host/group operations, public rendering and shared utilities:**
   split by actual ownership; do not move a dependency into a broad 'shared'
   module merely to satisfy the gate. Explicitly classify remaining outer
   adapters when a context is migrated.

## First phase checkpoint

The migrated application boundary covers subscription decisions, device
admission, account selection and batch changes; saved-config drafts and
checked application; node enrollment, read-only observability, Xray and
BlazeCore control; identity roles, delegated API keys, and individual administrator
account creation, modification and removal. This is not a declaration that all
routes, repository methods, rendering formats or jobs have been extracted.

Reviewed remainder at this checkpoint, grouped by the **original module
location** (the exact module and edge names are in the JSON ledger):

| Original location | Modules | Dependency edges |
| --- | ---: | ---: |
| `operation` | 21 | 166 |
| Top-level `node_*` contracts and operations | 15 | 71 |
| `subscription` renderers and original helpers | 21 | 69 |
| `core` | 7 | 41 |
| `core_configs_catalog` | 21 | 36 |
| `utils` | 13 | 32 |
| `notification` | 5 | 24 |
| `composable_presets` | 2 | 9 |
| `settings` | 1 | 4 |
| `subscription_delivery` | 1 | 3 |
| **Total** | **107** | **455** |

These numbers are import debt, not lines of business logic or a percentage
complete. In particular, counts omit intentional infrastructure adapters. The
second phase addresses the remaining public subscription writes and parts of
rendering/dispatch, catalogue composition, node commands, admin queries and
bulk, and settings, webhook dispatch and host/group operations. Retain the full
API/schema comparison and request/DB behavior checks at each cutover. The
JSON ledger is authoritative during work in progress; the table records the
first accepted phase, not the live candidate.

## Second phase checkpoint

The second pass extended the same boundaries to administrator directory and
usage, guarded bulk commands, subscription writes and delivery hints, node
Xray control and reported outcomes, host/group reads and edits, standalone
editor field writes, settings projection and publishing, notification dedup
and dispatch, and scheduled history/threshold maintenance. The outward
FastAPI, SQL, crypto and queue adapters keep their existing contracts.

Exact current import ledger at this checkpoint:

| Original location | Modules | Dependency edges |
| --- | ---: | ---: |
| `operation` | 21 | 149 |
| `node_*` | 15 | 69 |
| `subscription` | 21 | 67 |
| `core` | 7 | 41 |
| `core_configs_catalog` | 21 | 36 |
| `utils` | 13 | 32 |
| `notification` | 5 | 24 |
| `composable_presets` | 2 | 9 |
| `settings` | 1 | 4 |
| `subscription_delivery` | 1 | 3 |
| **Total** | **107** | **434** |

The module count does not fall until a legacy module is fully retired or its
remaining dependencies are explicitly proven as transport/composition.
Examples still outside the clean boundary: remaining renderer-specific
and commercial-access decisions, saved record lifecycle/preset composition,
node accounting and reconciliation, bulk host runtime updates, admin
session/role reconciliation, and infrastructure workflow owners. These are
migration targets, not new compatibility requirements or blanket exclusions.

## Registered-route audit

Completion is judged on user-facing behavior, not a declining import count.
Map every registered route group and its background entry points to the
application policy it invokes or to its intentional outward owner. HTTP
authorization, exception and DTO translation, CAS/locks, storage and
cryptography remain at those outward boundaries. A facade that still decides
whether or in what order to make a material business change is not yet a
transparent adapter.

| Registered area | Inward policy and scheduling boundaries | Intentional outward owner |
| --- | --- | --- |
| Identity, admin, API keys, roles, passkeys, setup | Session admission and credential precedence, role/key/account lifecycle, scoped admin query and bulk commands, proof sequencing, targeted passkey authorization, owner lifecycle with one-time setup keys. | Signed credentials, password/WebAuthn algorithms, request/Origin and proof encoding, SQL/durable challenge CAS, challenge DTOs. |
| Subscription, subscription access/template, Client Template | Scoped UUID management, entitlement, admission, reset and event ordering, device controls, signed-link retention/rotation, browser/manual/native response and delivery policy, template ownership and mutation sequencing. | Secret signing and storage, typed rendering codecs, database projections, concrete queue/signing transports and retained migration routes. |
| Saved configurations, composable presets, Core Presets | Prepared apply and guarded receipts, current/protected editor drafts, field/record lifecycle, assignment eligibility, reusable block admission and compilation, preset preview/bind/mutation with protected resolution. | Encrypted JSON and key loaders, row locks/revision stores, codec/metadata projection, raw runtime export. |
| Host/group/balancer and generic Core | Directory and scoped mutations, route-target validation, invalidation ordering, stable reorder, protected assigned-record deletion, WireGuard subnet admission, usage preview and reconciliation. | SQL row shapes, assigned-material projection, actual kernel/device IO, metrics and UUID data loading. |
| Node control, registry and runtime notifications | Enrollment, admission and results, lifecycle transitions, observable public and private projections, protected native grants, reconciliation and accounting mode changes. | WSS/protobuf, reporting transport, credential verification and cryptography, generation CAS, private handler payloads. |
| System, settings, analytics, scheduled jobs and telemetry | Scoped system and analytics views, settings ownership/accounting changes, webhook dedup/intake/dispatch, reminders, snapshot cleanup and post-commit expiry handling. | Caches, clocks, concrete queues/timers, metrics/reporting infrastructure, request normalization, diagnostics rate limiting, DB projections. |
| ACME and TLS preset operations | Order/lease admission and issue/renew state sequencing, certificate rotation and webhook admission, binding/deletion checks and after-commit refresh ordering. | Concrete DNS/CA clients, TLS crypto/storage, SQL CAS, token verification, WSS, certificate parser and existing ACME fault noted below. |

Before declaring a path fully migrated, exercise the existing public caller
against a disposable database, confirm denial and commit/failure order as
applicable, and verify constant request and response schemas. A scheduled
quota reset query with an unconditionally false predicate is not a live
mutation and must not be activated in a parity refactor.

## Current-main coexistence and coverage limits

The frozen acceptance target for current-main coexistence is the local
`7446fe9` editor baseline, not the older `1ec3916` donor base. Compare the
all-in-one OpenAPI document (240 paths and 313 documented methods) and
the separately enumerated 28 registered routers (326 total entries: 313
documented, 12 hidden HTTP and one WebSocket). OpenAPI alone cannot verify the
migration aliases or the node WebSocket. Compare the method, path, visibility,
handler name and owning module for every registered entry.

The generic Core APIs do not substitute for targeted Xray apply: the latter
must retain exact operation/principal/node/source/revision and expected
generation, acknowledge only an applied revision, reject omitted/stale or
unauthorized availability, and never retry a duplicate submission. Strict
BlazeCore checked receipts must retain error/success exclusivity,
inventory shape/order, capability/session/revision checks, and protected
named-rule/runtime controls. SQL/protobuf transport is intentional outer
machinery; matching a route schema alone does not establish these behaviors.

The final use-case probes also distinguish generic Core edit and protected
delete admission, editor history and checked assignment from transport:
an assigned Core blocks a type change before its attached presets do;
a same-engine edit preserves owned preset fields; deleting a missing batch
does not bypass default-Core or assignment protection. A history restore
saves only (no implicit deploy), with the original archive/revision guard
ordering. An exact accepted BlazeCore assignment replay is returned before
asking for new disruption confirmation; a new disruptive assignment still
requires confirmation. The ingest/version/crypto adapters never choose
among these outcomes.

The current-main Xray assignment fan-out separates an exact selected
configuration/revision and runtime-availability admission, the batch cap,
stopped-Node skipping and restart/reconfigure/deploy selection from the SQL
session. The SQL adapter retains ordered row locks, the old-generation CAS
and its rollback, protected reference validation, and exact target receipt
staging before the same commit. Generic dispatch never creates a targeted
receipt and cannot implicitly start a stopped Node. The separate enrollment
policy selects a reported Classic hostname only for the original placeholder;
the database still enforces the placeholder condition atomically, so a
concurrent operator rename remains protected.

Registered lifecycle checklist for the final architecture acceptance, in
addition to the saved-editor and administrative subscription-template
contexts:

- **Client Template** (singular write routes, plural lookup/bulk routes):
  parser-specific diagnostics feed shape policy and system/default/last
  replacement rules, then concrete reference clearing/persistence and cache
  dispatch. YAML/JSON/Jinja rendering and DTO conversion stay in adapters.
- **ACME**: owner order readiness, scoped claim/issuance, explicit and due
  renewal, error and post-publication sequencing are checked with a simulated
  issuer. Lego, DNS accounts/provider calls, archive handling, certificate
  parsing and SQL leases are outer. By design, no real CA or DNS request is
  part of local verification.
- **TLS Presets and Core Presets**: rotation and certificate-webhook rules,
  secret-free format/placement validation, binding and administrative write
  decisions sit at separate real boundaries. Token/digest verification,
  certificate parsing, encryption and private node projection remain adapters.
- **Administrative composable preset blocks**: create/update/delete,
  reference impact and restricted TLS-pair preparation are distinct from
  saved-editor workspace/binding/expansion. Reuse shared protected material
  only at the existing adapter and never expand its public metadata.

**Active migration-link contract:** preserve both hidden, GET-only
`/{legacy_prefix:path}/{token}` forms (with and without the trailing
slash), plus signed `/sub` GET/HEAD and canonical info/raw/apps/usage.
The current Links UI and API both write/read the supported legacy URL and
expiry/last-used metadata and `keep_previous`; current WayLane signed
URLs may themselves be retained during public-UUID rotation. Do not equate
an OpenAPI-hidden route or a legacy label with unused implementation.
A separate client-only shim can be removed only when it has no current
emitter, consumer or documented format. No historic rows, migrations or
upgrade readers have been rewritten.

Retired private subscription helpers: the uncalled by-object renderer,
owner reassignment single/bulk methods and their exclusive request/SQL
helpers, and the unregistered next-plan operator wrappers. Existing
permission-model fields and the separately tested next-plan persistence
helper remain intact. The old unused `detect_client_type` UA helper was
removed; live `detect_client_rule`, configurable render formats, and the
currently emitted apps/deep-link catalog remain. Two numeric TLS hydration
helpers were removed after proving that no registered route/job/caller used
them; active UUID TLS materialization and binding storage remain. None of
these removals changes a public route.

Known baseline exclusions: legacy generic settings round-trip expects HTTP
200 where the existing subscription-authority fence returns 410; five old
HWID and thirteen old markup cases reproduce on the original baseline.
The optional combined proto identity test needs `grpc_tools`, unavailable
in the prepared local Python environment. ACME's existing post-commit `_apply`
callback is absent from the TLS router: an offline issue/renewal preserves
READY and both old/current bindings, but does not establish live deployment.
Local passkey HTTP tests exercise real WebAuthn option generation, scoped
challenge persistence, 4xx mapping and replay rejection. Proof verification
is stubbed where a hardware authenticator would be required, so these checks
do not establish end-to-end enrollment. Existing explicit
`ValueError` forms in strict receipt validation and Pydantic validators are
deliberate public behavior; their TRY004 lint warnings are not evidence of
new dependency violations.

A green gate covers static module ownership and dependency direction, not
runtime behavior, installed clients or live-node compatibility. Verify those
separately where the change requires them.
