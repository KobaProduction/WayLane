# WayLane Backend — agent map

Source: https://github.com/KobaProduction/WayLane/tree/main/services/backend

Reusable engineering guidance: https://github.com/ArthurKoba/ai-agent-workflow
Read the upstream workflow AGENTS.md and load only task-relevant skills.

## Panel decisions

Read the thin Node and Agent contract in the root AGENTS.md and
[Node Control](../../shared/contracts/NODE_CONTROL.md). Resolve eligibility,
network allocation and document semantics here. Check the effective applied
profile when projecting grants. Use existing executor capabilities whenever
the requested behavior is already expressible.

## Subscription Access

When changing `/sub` delivery, admission, HWID, response policies, browser
HTML or signed device webhooks, read the normative
[Subscription Access contract](../../docs/contracts/subscription-access.md)
first. It defines stage order, the default-English response invariant, strict
device limits and SA-01–SA-12 acceptance evidence. Update its evidence with
any implemented or tested behavior; backend OpenAPI remains schema authority.

## Boundaries and verification

Keep domain and application modules framework-free. Adapt SQL, HTTP, jobs
and runtime integrations outside the domain through explicit ports. Run the
architecture gate and import smoke tests; never add a debt entry to pass CI.

Maintained application functions must meet cognitive complexity <= 15 and
function-body size <= 20 physical lines of code; keep readable layout and
extract independent responsibilities rather than hiding control flow. Only
genuinely generated code or documented immutable historical data is outside
the configured source scope. Ruff and the function checks are mandatory in
the configured lint command, including staged source at commit time.

Before integration run scripts/verify.sh, the full required offline suite,
and the PostgreSQL contracts when touching persistence or transaction
semantics. The CI jobs enforce these gates and the backend image build.
The staged hook is not a substitute for tests or migration checks.

## Code and contracts
- `app/`: FastAPI API, persistence and node orchestration.
- `app/templates/subscription/`: current subscription HTML.
- `dashboard/__init__.py`: adapter for the separately built frontend.
- `scripts/verify.sh`: backend checks, also used by GitHub Actions.
- `ARCHITECTURE.md`: clean architecture layers, dependency gate and migration ledger.
- `UPSTREAM.md` and `LICENSING.md`: source provenance and license scope.
- KobaProduction owns the WayLane panel, its standalone subscriptions and deployment. The Koba runtime topology is maintained in `ArthurKoba/infrastructure`.
- A separately configured external commercial Core may own specific subscription policies; this optional integration is not a WayLane product owner or a default Koba dependency.

Preserve API and migration compatibility by default; do not change production without authorization.
**WayLane UUID-only identity decision (Issue #21):** the former technical `User` model is replaced with UUID-first `Subscription`.
Remove public `/api/user*`/numeric-ID routes **with their consumers and tests**, not as aliases.
**Current UUID-only identity decision:** `Subscription.uuid` is the sole persisted
subscription primary key (UUIDv4). All subscription foreign keys (`subscription_uuid`), node telemetry
and durable device events refer to UUIDs. WayLane's own Node Protobuf uses
`Subscription.subscription_uuid`; only the Xray adapter translates it to the third-party
`Account.email` technical field. Do not invent a contact email or `User` ORM model.
There is no `Subscription.id` synonym or other alternate identity: application code uses
`Subscription.uuid` and explicit `subscription_uuid` names. Admin and Node IDs remain
their own entities. Preserve data through versioned Alembic migrations; keep DEV
rollout separate from production.
For explicitly Core-managed subscriptions, VPN Core maintains the commercial
subscription mirror and pushes revision-fenced entitlement/policy changes
through the scoped WayLane management API. WayLane validates and commits those
changes locally, queues Node reconciliation, and is the final runtime
enforcement authority for public subscription delivery. Public `/sub` requests
validate the token and enforce WayLane's provider status, expiry and traffic
quota first; these technical denials never call an external service. Then
WayLane evaluates its committed entitlement. Only when local entitlement
denies access may the optional signed commercial-access webhook configured in
Subscription Access call Core; a signed 204 allows the commercial gate for
that request only, 403 denies, and timeout/unexpected response fails closed
with 503. Normal locally allowed requests never call Core; no external allow is
cached or written into local state. WayLane always enforces its own client,
format and HWID/device policy after a commercial allow. The webhook URL,
timeout and private-network permission belong in the Subscription Access UI;
both private-network permissions default to false and require explicit
per-webhook approval for trusted internal destinations. Do not introduce a
Core URL or internal-host allowlist environment variable.
Keep the existing restrictions on administrator/legacy overrides of
Core-synchronized fields unless an explicit ownership policy change is
approved. Standalone Koba subscriptions do not require a separate Core service.

WayLane Node registration/Discovery and the associated IP registry live in
`app/routers/node_registry.py`; the authenticated binary WSS transport lives in
`app/routers/node_control_ws.py` and `app/node_binary_transport/adapters.py`.
Issue #21 retires the historic `app/node/`, `waylane_node_bridge/`
and NATS NodeService RPC. Runtime subscription admission and opt-in commercial
usage must use UUID-first authenticated WSS desired-state and cumulative
StatsService cursors, never the old reset-on-read RPC.
Historical Alembic revisions and archived aggregate tables remain for
forensic and in-place schema continuity; do not repurpose them as live Node
control. New registrations must not mutate legacy numeric `nodes`, hosts,
certificates or subscription endpoints.
