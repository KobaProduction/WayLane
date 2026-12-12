# WayLane Backend — agent map

Source: https://github.com/KobaProduction/WayLane/tree/main/services/backend

Reusable engineering guidance: https://github.com/ArthurKoba/ai-agent-workflow
Read the upstream workflow AGENTS.md and load only task-relevant skills.

## Subscription Access

When changing `/sub` delivery, admission, HWID, response policies, browser
HTML or signed device webhooks, read the normative
[Subscription Access contract](../../docs/contracts/subscription-access.md)
first. It defines stage order, the default-English response invariant, strict
device limits and SA-01–SA-12 acceptance evidence. Update its evidence with
any implemented or tested behavior; backend OpenAPI remains schema authority.

## Code and contracts
- `app/`: FastAPI API, persistence and node orchestration.
- `app/templates/subscription/`: current subscription HTML.
- `dashboard/__init__.py`: adapter for the separately built frontend.
- `scripts/verify.sh`: backend checks, also used by GitHub Actions.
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
For explicitly Core-managed subscriptions, the configured external Core owns
commercial entitlement and tariff policy. WayLane must reject administrator
or legacy changes to their group/traffic/expiry/admission state, including
indirect bulk operations. Standalone Koba subscriptions do not require a
separate Core service.

WayLane Node registration/Discovery and the associated IP registry live in
`app/routers/node_registry.py`; the authenticated binary WSS transport lives in
`app/routers/node_control_ws.py` and `app/node_binary_control.py`.
Issue #21 retires the historic `app/node/`, `waylane_node_bridge/`
and NATS NodeService RPC. Runtime subscription admission and opt-in commercial
usage must use UUID-first authenticated WSS desired-state and cumulative
StatsService cursors, never the old reset-on-read RPC.
Historical Alembic revisions and archived aggregate tables remain for
forensic and in-place schema continuity; do not repurpose them as live Node
control. New registrations must not mutate legacy numeric `nodes`, hosts,
certificates or subscription endpoints.
