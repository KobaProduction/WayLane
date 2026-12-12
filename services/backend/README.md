# WayLane Backend

Repository owner: **KobaProduction**. Independent FastAPI VPN control-plane backend derived from PasarGuard Panel.

WayLane uses UUID-first commercial `Subscription` identities and independent
Agent/Node over authenticated binary WSS. The historic PasarGuard NodeService
RPC, bundled Python bridge, numeric Node CRUD and reset-on-read worker code
are retired in Issue #21. This source refactor is not proof of a deployed
runtime migration, public VPN ingress or accepted commercial traffic billing.

The dashboard frontend source is now part of this same repository at
`services/frontend/`, with its own service and CI scope. Where an existing
backend-integrated compatibility artifact is required, use
`./scripts/install_frontend.sh <path-to-frontend-build>` to install an
existing React build under `dashboard/build/`; do not clone another repo.
The `dashboard/__init__.py` integration remains a compatibility path.
The API Dockerfile **must not** attempt to compile the frontend during container startup.
The active Coolify DEV Backend uses the organizational `KobaProduction GitHub`
Git Source, not the personal-account `koba-coolify-github-deploy`. Its
push-triggered Watch Path is **`services/backend/**`**. Its Dockerfile, dependency locks and
both Compose definitions are owned by this folder; a frontend-only change
must not redeploy the Backend or restart PostgreSQL. Likewise, a backend-only
change must not rebuild Frontend. The Frontend uses `services/frontend/**`;
Dependencies and the stable Node/Agent are manual-only.
For exact Coolify settings, future build-path changes and real deployment
verification, follow the [deployment owner matrix](../../deploy/README.md).

The new Vue admin dashboard and subscription view will replace the temporary
React UI and built-in HTML page in separate migration steps.

WayLane is a standalone KobaProduction panel; an external commercial Core
receiver is optional and is never a default dependency for Koba. Do not
migrate client tokens or production Nodes as part of an unrelated build.
Build and deployment are not validated until runtime/container tests are performed.
See UPSTREAM.md for copyright and AGPL-3.0 obligations.


## AI workflow and verification

Read `AGENTS.md` and the task-specific rules from
[AI Agent Workflow](https://github.com/ArthurKoba/ai-agent-workflow).
On a new checkout enable the tracked hooks with
`git config --local core.hooksPath .githooks`; run `./scripts/verify.sh`
before attempting a push. CI runs the same repository-specific gate.

**Bootstrap limitation:** Passing these checks does not prove runtime
deployment compatibility, or complete the eventual Vue/HA migration.

Licensing note: GitHub root MIT `LICENSE` does not replace the upstream copyleft license applicable to derived code. See `LICENSING.md` and `LICENSE.UPSTREAM`.

## UUID-first Node subscription synchronization — WSS desired state

Only approved WayLane Node Registrations own autonomous VPN Cores. The stable
Agent owns Rootless Docker; the replaceable Go Node keeps one outbound binary
Protobuf WSS to the Backend. The historic NATS Node RPC subjects and JetStream
node-user synchronization KV queues are not consumed or created by this
implementation. NATS is still used independently for scheduler/product
notifications and multi-worker coordination.

Administrators explicitly enroll a VLESS, VMess or Trojan inbound into
managed subscription admission in Node Registry. Commercial state is read from
the DB and included only in authenticated WSS Core desired-state payloads;
no subscription credential is persisted in the public editor config. A change
to entitlement, group, expiry, quota or admin policy queues the next generation
without ever mutating unregistered/manual SOCKS5.

The historic reset-on-read RPC usage job is removed. New Xray counters are
collected only with explicit Node runtime opt-in, deduplicated by UUID and
Xray process epoch, and can perform transactionally fenced commercial usage
accounting only when a separate Backend operator flag is enabled after real
traffic acceptance. The flags default OFF. See `shared/contracts/NODE_CONTROL.md`
for the transport/usage boundary and explicit deployment acceptance gates.

## Node Registry tokens: Discovery and shared GitHub Container Registry

The authenticated operator API owns Node-scoped OCI repositories and the
separate **Nodes → Tokens** panel. Discovery invitations support creation,
renaming, expiry and auto-approval changes, enable/disable, and one-time
secret rotation. An invitation secret is never returned by listing and is
stored as a one-way hash. A rotated invitation changes new enrollments only;
previously registered Node identities remain valid.

One optional shared GHCR credential for the official
`ghcr.io/kobaproduction/waylane-node` repository is stored in the encrypted
`node_shared_registry_credentials` table (Alembic `c4bd1a9fa212`). Routes
`GET/PUT/DELETE /api/node-registry/tokens/ghcr` deliberately have **no
plaintext read operation**: GET returns non-secret metadata, PUT saves or
replaces, DELETE removes. At authenticated Node update dispatch, Backend uses
Node-specific GHCR credentials when present, otherwise the shared identity.
The token is not stored in the operation journal or rendered in Node API
responses. Custom registries never inherit the GHCR token.

## Optional standalone DEV subscription admission (no VPN Core payment dependency)

The default mode preserves VPN Core commercial authority. In the isolated
WayLane DEV environment only, set the **runtime-only** Backend variable
`WAYLANE_DEV_ALLOW_UNPAID_SUBSCRIPTIONS=true` with
`DEPLOYMENT_ENVIRONMENT=development` to permit subscriptions with persisted
`entitlement=payment_required` to receive `/sub` output and be included in
explicitly managed VLESS/VMess/Trojan and BlazeCore WSS grants. This is for a standalone
synthetic VPN pilot and does not call an external billing service.

The switch defaults **false** and does nothing outside the exact development
environment. It does **not** turn a suspended/cancelled/expired entitlement
into an active one and never overrides technical disabled/on-hold policy,
quota, expiry, group, admin, or device restrictions. Only standalone subscriptions with zero Core-owned entitlement and policy
revisions are eligible for the synthetic payment exception. A Core-managed
`payment_required` UUID is excluded from managed Xray and BlazeCore WSS
reconciliation and native document delivery, even in this DEV mode.
The stored commercial
entitlement remains unchanged so reverting the switch immediately restores
the external Core payment gate; the UI can still display `payment_required`
as billing metadata while the DEV access is allowed. Never enable this switch
in a production deployment. Core's scoped entitlement API and its RBAC are
unchanged. See [deployment contract](../../deploy/README.md).

## BlazeCore release upgrades without losing protected native configuration

The `PUT /api/node-registry/nodes/{node_uuid}/blazecore` lifecycle endpoint
accepts an explicit `preserve_configuration: true` flag on both the
`stop` and subsequent `deploy` requests. Only use this for an authorized
image upgrade on the same approved Node. It retains the encrypted native
profile/public XHTTP mappings and the exact group binding, while advancing
the desired generation and invalidating all previous access leases. After
new-image deployment the existing profile revision is requeued for Node's
normal native CLI preflight and authenticated WSS receipt; failed profiles
must not expose subscription endpoints. Never accept image readiness alone
as proof of VPN handshakes or complete IP routing.

The default, `preserve_configuration: false`, preserves the existing
explicit stop/deploy semantics: delete profile and group bindings. Skipping
the flag on either side destroys the retained configuration. Always verify
the stopped generation before issuing deploy, and validate the new image's
immutable digest before changing the desired Core generation.

## Reusable BlazeCore configuration catalog (incremental Issue #29)

`blazecore_saved_configs` stores independently named, revisioned BlazeCore
native documents encrypted with the existing WayLane TLS vault. The initial
`POST /api/core-configurations/blazecore/from-node` command captures only
an **applied, running** Node profile; it copies the encrypted native entries
and public XHTTP metadata without decrypting credentials into the browser.
The read-only catalog endpoint exposes only name, ID, revision, safe native
summary and timestamps. Name changes use expected-revision CAS.

`PUT /api/core-configurations/blazecore/{id}/assign` requires Node and
Core RBAC and explicit expected Node/profile/document revisions. It loads the
protected document inside Backend, reuses the established native validator,
Node preflight and desired-profile CAS, and records the source document ID
and revision on the Node profile. Save/rename is never implicit apply; a
source document remains unchanged by applying it. Direct native-editor
changes clear this association to avoid stale provenance.

The standalone catalog also supports creating **empty encrypted drafts**
without a Node (`POST /api/core-configurations/blazecore`). Its typed
Mixed/SOCKS editor uses `GET/POST /{id}/local-proxies` and
`PATCH /{id}/local-proxies/{entry_name}` with revision CAS. It never returns
proxy usernames or passwords: blank credential fields preserve old values,
and writes re-encrypt the entire native document. Newly created local proxy
listeners bind **127.0.0.1** with explicit DIRECT routing, never public
unauthenticated sockets. Editing a catalog document does not restart Node;
an operator must explicitly reapply the new revision. The editor intentionally
keeps existing XHTTP/REALITY, WireGuard peers, DNS and routing entries without
exposing those fields; typed editors for these are future work.

This is an incremental #29 slice, not full cross-engine authoring. Saved
literal listen addresses and XHTTP ingress identities must be reviewed before
applying the same document to a different host; the API does not promise port
remapping or replace per-host firewall/ingress. Existing profiles, groups,
leases and Xray CoreConfigs are unchanged by this additive migration.


**Document lifecycle:** authorized operators can copy a protected BlazeCore
configuration without decrypting credentials into an API response; the copy
starts at revision 1 with no Node assignment. `GET /api/core-configurations/blazecore/{id}/assignments`
requires both `cores:read` and `nodes:read` and returns only Node identity and
source/profile revision/status. `DELETE /api/core-configurations/blazecore/{id}?expected_revision=N`
requires `cores:delete` and rejects stale revisions or any active assignment;
it never detaches a running Node. Standalone document creation requires only
`cores:create`, not Node read permission. All changes to a saved document
remain separate from explicit Node Apply/CAS and the protected native profile.

## Database migrations — existing PasarGuard databases are supported

The original **160 Alembic revisions** from PasarGuard Panel (pinned in
`UPSTREAM.md`) are retained unchanged. The historical root is
`94a5cc12c0d6` and the historical tip is `c8d2e4f6a1b3`. The WayLane
`21bec95874f4` revision now **continues that tip** instead of replacing the
entire migration graph with a second, incompatible baseline. Subsequent
WayLane migrations (`bd1c0d80d86f` and later) remain forward-only features.

Both an empty database and an existing database on a known PasarGuard Alembic
revision advance using the same `alembic upgrade head` history. An existing
installation keeps its users, subscription settings, roles, credentials, JWT
signing key, and node data; the WayLane bridge never bootstraps or overwrites
those rows. On PostgreSQL it converts three columns from JSON to JSONB to
align with current model types; the existing upstream server defaults are
intentionally retained. On SQLite/MySQL the bridge does not change column
storage types. The preserved `bootstrap_seed.json` is a read-only fixture for
verification; the historical migrations own actual fresh-database seeding.

**Early WayLane preview databases only:** revisions formerly named
`waylane_0001` through `waylane_0004` are no longer revision IDs in the
main Alembic graph. After a verified backup and before a normal
`alembic upgrade head`, reconcile one of these *already applied* previews
using `python -m scripts.reconcile_legacy_waylane_revision` (dry-run) and
the explicit `--apply` option. This script validates the expected
application table/column state, then updates only `alembic_version`; it
refuses all unknown revisions. It must never be used to skip migrations on
a PasarGuard database. Rehearse on a restored database first; do not apply
to production without authorization.

**Before migrating a production PasarGuard database**, capture a consistent
backup, verify its current `alembic_version` is on this exact ancestry, and
rehearse a full upgrade on a restored nonproduction clone. JSON-to-JSONB
conversion obtains PostgreSQL DDL locks and normalizes JSON representation;
validate stored settings, device keys, nodes, users, custom extensions, and
application compatibility before planning a maintenance window. Never stamp
an unknown revision or run migrations against any production database without
explicit deployment authorization. The restored historical files are
protected by `app/db/migrations/legacy_history_sha256.json` and the verify
script, so future modifications cannot silently rewrite migration history.


## API key format and migration

New administrative API keys use `waylane_<UUIDv4>`; the shortened admin list
representation fits the existing 16-character database column. Newly created
and rotated keys follow this format, and authorization rejects the historical
`pg_key_<UUIDv4>` prefix. Previously issued keys **cannot be renamed** because
only their hashes are stored: reissue or rotate keys and update clients
explicitly before deploying this breaking change. No existing database keys,
client credentials or running VPN nodes are changed by this source update.

The legacy PasarGuard NodeService RPC and the bundled Python bridge have
been retired from active WayLane code under Issue #21. The only supported
runtime Node transport is the autonomous outbound `waylane.pb.v1` binary
WSS/Protobuf session; the stable Agent still owns the private Rootless Docker
lifecycle. Historical upstream source/license notices remain in Git history
and `LICENSING.md`. No old gRPC/REST Node credential or numeric Node API
remains a supported deployment contract.

## First local development owner (CLI)

After starting the isolated development PostgreSQL on `127.0.0.1:15432`
and migrating `waylane_dev`, initialize the **first** administrator using
`python waylane-cli.py init-owner` with the same local environment as the API.
The command reuses the application's regular admin validation and password
hashing, requires an empty admin table and the seeded owner role, and refuses
non-local or non-development databases. It creates a high-entropy password
and writes it to `.runtime/dev-owner-credentials.json` with mode 0600,
without printing credentials. The entire `.runtime/` directory is ignored
by Git. It refuses repeated
bootstrap or overwriting existing credentials. Sign in through
`POST /api/admin/token` with the locally stored username and password.
For normal managed environments use the existing one-time setup-key flow.



## Autonomous Xray subscription admission (Issue #21, DEV)

The admin Node Registry provides an explicit per-inbound switch for managed
commercial subscribers on approved autonomous Nodes. The inbound must be a
VLESS, VMess or Trojan entry with an empty public client list, and its tag must
exist in the subscription Group/inbound catalog. The core's saved JSON and
`node_agent_xray_desired` remain free of generated client credentials.

On a committed subscription update, the Backend queues a new desired Xray
generation. At WSS delivery it re-reads the latest UUID-first commercial
admission, group memberships, expiration and quota, and hydrates clients only
into the authenticated Protobuf payload. Empty admission revokes all managed
clients on that inbound, but never edits manual SOCKS5 or unrelated listeners.
This replaces the retired NodeService subscription-delivery RPC. It does
not itself prove real public ingress or commercial traffic attribution: these
remain separate acceptance gates for Issue #21.

Alembic revision `b31d7a92c060` creates only the opt-in binding table;
no existing Node, Core or subscription is opted in by the migration. A source
push does not authorize deployment or enabling commercial traffic on `tambov`.


## UUID-first Xray traffic telemetry and gated billing (Issue #21)

An approved Node with the negotiated read-only capability may report bounded,
non-reset StatsService counters by
canonical subscription UUID over binary WSS. `node_agent_xray_usage_cursors`
persists a monotonic per-Node/per-UUID cursor and cumulative totals across
Xray process restarts; duplicate frames, stale epochs and decreases cannot
charge bytes twice. The admin `/api/node-registry/nodes/{node_uuid}/xray/usage`
view remains diagnostic; displayed totals can include an unbilled initial
baseline. New Node versions enable `stats` and per-level user policy counters
when materializing Xray; existing Cores may require an explicit restart.

After successful client-traffic acceptance, an authorized administrator enables
quota accounting in **Settings → Traffic accounting**. It defaults off and is
persisted in the application database, not an environment variable. The
`GET/PUT /api/settings/traffic-accounting` endpoints require settings read/update
permissions. Changes apply immediately; a mode transition invalidates all
billing baselines atomically, including those of offline Nodes. Cursors initialize to
the current stats value without back-charging previous observations, then
atomically increment Subscription and owning Admin usage only by new verified
UUID deltas. Repeated frames, old epochs and counter resets are ignored.
Quota transitions queue a new desired Xray generation. Hourly UUID usage
aggregates power new analytics separately from archived numeric Node history.

The source change alone does **not** validate an installed Node version,
client traffic, commercial reconciliation or actual host firewall access.
Keep quota accounting off until an authorized runtime acceptance verifies
SOCKS5 unaffected and explicitly enrolled commercial inbounds.

## Backend operational telemetry (OTLP / SigNoz)

The existing Backend OTLP exporter emits the following bounded events under
`service.name=backend` and the configured namespace/environment. No additional
Node exporter, protocol, scheduled poll or billing flag is introduced.

| Event | Diagnostic meaning |
| --- | --- |
| `backend.telemetry.ready` | Operational event schema version; exporter initialized, not proof of receipt |
| `node.wss`, `node.heartbeat` | Connection lifecycle, accepted heartbeats and negotiated Xray stats capability |
| `node.xray.state`, `node.core.result`, `node.xray.delivery` | Persisted desired/applied generations, reported result, queued or failed preparation |
| `node.xray.admission` | Prepared managed inbound and client binding counts (not an applied result) |
| `subscription.reconcile` | Number of target Nodes, including zero, and reconcile outcome |
| `node.xray.usage` | Committed aggregate accepted/ignored samples and observed/billed bytes; not per-user usage |
| `subscription.core_admission` | Signed commercial authorization outcome, provider HTTP status and duration |

Events contain only enumerated outcomes, bounded numbers/booleans and an optional
stable truncated SHA-256 reference to an infrastructure Node UUID. They do not
contain subscription UUIDs, addresses, hostnames, tokens, credentials, raw
configurations, arbitrary error text or per-subscription counters. A prepared
payload is not proof of client connectivity; absent usage observations do not
mean zero traffic. Heartbeat/state events reuse the existing WSS control flow.
Read-only usage observations require the negotiated capability on an authenticated
Node session and must never implicitly enable commercial billing.

## TLS certificate presets (feature migration `bd1c0d80d86f`)

After the historical migration chain, `21bec95874f4` performs only the
compatibility bridge. Feature migrations are incremental; `bd1c0d80d86f`
adds TLS presets and per-node inbound bindings. Apply with `alembic upgrade head`.

Configure a stable **Fernet encryption key** as `WAYLANE_TLS_SECRET_KEY`
before adding presets. Protect and back up this secret separately from the DB:
losing it makes stored TLS private keys undecryptable. Only the public
certificate and metadata are returned by the admin APIs. A webhook token can
be generated per preset (shown once); its SHA-256 digest is stored in DB, and
the token is accepted solely for that preset's certificate rotation endpoint.

API: `/api/tls-presets` and `/api/tls-presets/targets`. Presets bind to an
existing TLS-enabled Xray inbound on an explicitly selected node. The private
key is decrypted into the ephemeral node-facing `Start` request, never the
persistent core JSON. Certificate rotation force-applies only to bound nodes;
per-node outcomes are reported. External ACME/ACM provisioning is not yet part
of this feature.


## Client-side Xray host balancer groups

An administrator can manage named balancer groups under **Hosts → Xray
balancers** or via \`/api/host-balancers\`. A group contains **2–32 references
to existing individual hosts**, an Xray selection strategy (\`roundRobin\`,
\`random\`, \`leastPing\`, \`leastLoad\`), an optional 30–3600 second probe
interval, an enabled flag, and a flag that hides its member hosts from the
**Xray JSON** subscription only. These groups do not create listening
servers, forwarders or new node configuration.

Each eligible member is resolved through the existing user authorization,
host-status and per-user outbound generator. Its own TLS, transport, protocol
and credentials are retained. One additional Xray client profile is emitted
with unique outbound/dialer tags, a matching \`routing.balancers\` selector and
a routing rule. \`leastPing\` includes \`observatory\`, while \`leastLoad\`
includes \`burstObservatory\`, probing a fixed public 204 endpoint. Regular
hosts stay visible in non-Xray subscriptions, since those formats cannot
carry this Xray-specific JSON structure.

**Balancing versus failover:** `roundRobin` and `random` distribute new
connections but do **not** probe or automatically exclude dead hosts. When one
member fails, a portion of connections will fail until it comes back.
For automatic failover use `leastPing` (background `observatory`), which
switches on successful updated probe results rather than retrying a failed
connection mid-stream. `leastLoad` uses burst sampling and may require one
to two full probe cycles (each about `5 * probe_interval`) to detect a dead
member; it favors stability over quick failover. Probes go to the fixed
public 204 endpoint through each member, so client network restrictions on
that endpoint may prevent healthy status observations. The actual failover
rate and latency depend on the Xray client version and configured interval.

Local integration verification with Xray 26.9.30, two disposable VLESS
servers and real SOCKS/HTTP traffic confirmed healthy routing, that plain
round-robin continues selecting an offline host, `leastPing` switching from
its active offline member, and `leastLoad` switching after its probe cycle.
The local test endpoint used an explicit, narrow `freedom.finalRules` allow
because current Xray blocks access to loopback/private destinations from
VLESS by default; this test-only exception is **not** installed in the
WayLane server configuration.

**Limits:** nested balancers and cross-format balancers are deliberately not
supported. All group members must be real hosts, not other groups. Hosts with
no authorized inbound or no active user protocol are skipped; a group with
fewer than two valid members is not emitted and does not hide single-host
entries. Host deletion refuses to remove a referenced member until the
group is edited or removed. Background reachability probing runs on the
client under Xray, not in the WayLane backend. Client software importing
only subscription URLs or per-outbound links cannot express a balancer;
test the actual Xray JSON import pathway and client core support.

## Automatic ACME issuance — OpenFlare-inspired DNS-01

The WayLane control plane follows the design of
[OpenFlare](https://github.com/Rain-kl/OpenFlare) (Apache-2.0):
encrypted DNS credentials, a managed ACME account/order lifecycle,
Cloudflare DNS-01, renewal due seven days before expiry and certificate
deployment to bound nodes. No OpenFlare implementation source was copied.

The Backend Dockerfile includes **lego v5.9.0** from the official immutable
release with architecture-specific SHA-256 verification. For non-container
installs set `WAYLANE_LEGO_BIN` to the trusted absolute executable path,
`WAYLANE_ACME_WORK_DIR` to a private 0700 filesystem directory, and
`WAYLANE_TLS_SECRET_KEY` to the same backed-up Fernet key used by TLS
presets. Only explicitly selected CA endpoints are accepted:
`letsencrypt-staging` (default) or `letsencrypt` (production).
For a deployment behind a DNS interception/FakeIP proxy that cannot
query authoritative nameservers directly, set the native Lego option
`LEGO_DNS_PROPAGATION_DISABLE_ANS=true` on the Backend resource only.
The default is false. This disables only local authoritative propagation
waiting; recursive checks and CA domain-ownership validation remain enabled.
Do not enable it as a blanket default or disable CA TLS verification.
If the system resolver cannot see current challenge records, use the native
`LEGO_DNS_RESOLVERS` setting with a comma-separated list of working
recursive resolvers (e.g. `1.1.1.1:53,8.8.8.8:53`). Empty uses Lego defaults.

A Cloudflare token needs Zone/DNS:Edit and Zone/Zone:Read, ideally scoped
to one DNS zone. The token is Fernet-encrypted in PostgreSQL. Account
verification checks active token status and zone read access; successful
DNS-01 issuance separately proves write access. PATCH keeps omitted tokens,
allows explicit removal of the optional Zone Read token, and preserves
account identity and linked orders.
Lego account and certificate files exist in private temporary directories
only while issuing; their persisted archive is encrypted.

In the TLS workspace, use **DNS accounts** to create, rename, verify,
replace write-only credentials or remove an unused DNS account. The separate
**ACME** tab issues a certificate for one or more DNS names (wildcards require DNS-01), then
attach the resulting TLS preset to chosen Xray node inbounds.
The issuance endpoint enqueues an application background task and returns
immediately; check `/api/acme/orders` to see persistent state.
An error never overwrites a previously valid TLS certificate.

For automatic renewal **schedule** `python waylane-cli.py acme-renew-due`
as a one-shot task (e.g. daily) in the deployment's authorized scheduler;
it does not create a process monitor or install a system service.
Manual admin alternative: `POST /api/acme/renew-due`.
An order with auto-renew enabled becomes due seven days before its expiry.
The same one-shot command recovers abandoned initial `pending` orders (after a
one-minute grace period) and `running` attempts whose lease has expired, even
if future automatic renewal was disabled. Failed auto-renew orders retry after
one hour. Each issuance attempt has a unique persisted fencing token: an old
worker cannot overwrite a certificate after another worker takes over its
expired lease. The scanner processes at most 100 orders per invocation;
subsequent invocations handle remaining eligible orders. For reliable recovery,
configure the external scheduler deliberately; no scheduler is installed by
the application itself.

The control plane only deploys successfully validated certificates to the
already explicitly bound nodes. The current order status indicates issuance;
node-level apply failures must be checked separately using TLS bindings and
node status. Staging certificates are **not publicly trusted**; obtain a
production certificate before real client traffic.

Limits: initial implementation supports Cloudflare DNS-01 only and lego v5,
not HTTP-01, EAB, DNS providers beyond Cloudflare, or an always-on scheduler.

## Subscription delivery, response policies and device webhooks

The original standalone Subscription Firewall is now a compatibility adapter
inside WayLane, not the authority for new subscription-delivery rules. The
operator workspace is **Subscriptions > Access**, with native client format
selection, refusal notices, HWID/device checks, event delivery and webhooks.
There is no reverse proxy, second device database or globally disabled
response-policy switch. The built-in PasarGuard `SubRule` format order and
headers remain editable through the same subscription settings.

The **unified operator contract** is `GET/PUT /api/subscription-access`:
`{etag, response_revision, config: {delivery, responses, devices}}`.
It composes the existing `settings.subscription`, `subscription_response_policy`,
and device-only fields of `subscription_firewall_config`; it does not create
another persisted copy or overwrite historical scenario data. A PUT locks the
settings row and current policy/device records, checks a composite strong
fingerprint against the submitted snapshot and updates all changed owners in
one transaction. Concurrent changes through the legacy `/api/settings`,
`/api/subscription-response-policies` and `/api/subscription-firewall` routes
invalidate affected snapshots and return HTTP 409 instead of silently losing
an administrator's edits. GET/PUT require the existing `settings.read/update`
permissions; webhook URL validation and protected signing-secret requirements
are unchanged. The main Access, Client responses and Devices forms now save
through this single contract; the old APIs remain for compatible callers and
existing event retry actions. The legacy scenario editor is no longer visible.

For normal config requests, classification of the User-Agent and `Accept`
occurs before response rendering, but classification is **not authorization**.
Token lookup, Core entitlement, expiration/traffic status and client-block
rules must be satisfied before config delivery; the automatic route then
selects a native format, and explicit format URLs verify their own manual-format
allowlist. Both routes run the same deny-only external device check and local
HWID registration/limit step before returning configs. Device limits remain per
subscription (plus existing global/role fallback/forced settings). Missing
`X-HWID` is rejected when effective `forced` policy requires it; a numeric
limit alone does not force the header. User-Agent is spoofable.

The browser `text/html` response has independently editable `browser_display`
options (UUID, status, traffic limit/use, expiration, profile title,
announcement, support, application catalog, config links). These are
presentation settings, not access grants. When config copying is disallowed,
the page can show only allowed metadata and hides config links **and app
import URLs**. If an external device receiver is configured, browser config
links are withheld without an `X-HWID`; link-producing browser/`raw` requests
run the same external/HWID admission when copying is permitted. Browser HTML
uses `Cache-Control: no-store`; custom client HTML templates remain a separate
operator-owned presentation surface.

Refusal rules are configured under **Subscriptions > Access > Client responses**.
They select an action by denial reason and User-Agent, and can format a normal
HTTP denial (including localized text and safe static headers), or an explicitly
configured inert Shadowsocks notice via HTTP 200 for compatible text-link
clients. No rule means the original secure HTTP denial. The 200 response never
contains usable VPN endpoints; unsupported/unknown formats and Core 503 cannot
be silently converted to a grant. For `http_error` notices, a browser receives
an escaped localized HTML error with the **original HTTP status**, not HTTP
200. Native success responses retain the existing global/per-client header
placement and output formats. The separate legacy response templates are
used only as an explicitly enabled fallback if no modern response policy has
yet been saved; they are not the source of truth.

The optional legacy device-check receiver accepts the existing
(subscription, IP, HWID) request and understands ACCESS_GRANTED,
ACCESS_DENIED, LIMIT_DEVICES and BOT_ERROR. It can deny but cannot grant Core
entitlement. On timeout it retains the legacy fail-open behavior for that
external check; WayLane's own HWID and commercial validation still apply.

The device event outbox records device.added, device.updated, device.removed,
device.reset and bounded device.limit_reached denials in the same database transaction
as the relevant device mutation or limit decision, and then attempts
delivery without blocking subscription requests. Events survive delivery
failures and can be retried explicitly via the admin API. The receiving VPN Core owns all product notification decisions, user preferences, recipients, Telegram/email templates and message delivery. WayLane only records device state and forwards a signed event with the canonical subscription UUID; it never sends user notifications or grants commercial access. The payload does not carry raw HWIDs.
Receiver idempotency uses the event ID.

To enable outgoing events set WAYLANE_DEVICE_WEBHOOK_SECRET to a protected,
random secret of at least 32 characters, then configure a HTTPS URL in the
designer. HTTP/local targets are only permitted during isolated local tests
with WAYLANE_WEBHOOK_ALLOW_LOCAL_TEST=1. For a legacy internal-only
service, operators may explicitly allowlist its exact host through
WAYLANE_WEBHOOK_ALLOWED_INTERNAL_HOSTS (comma separated), for example a
private bridge address. This is an explicit trust boundary, not a public
webhook default. Events are recorded only while webhook delivery is enabled.
The receiver verifies
X-WayLane-Signature (HMAC-SHA256 over the UTF-8 bytes of
X-WayLane-Timestamp + "." + request body); reject old timestamps and
deduplicate X-WayLane-Event-ID. No redirects are followed.

A repeatable integration test `tests/test_device_webhook_receiver_integration.py`
starts an isolated real Python HTTP server implemented in
`tests/support/device_webhook_receiver.py`, binds only to localhost and
generates an ephemeral signing secret. It verifies the real add/update/remove/
reset HWID path, HMAC-SHA256 signatures, 5-minute timestamp freshness, invalid
and tampered requests (401/400), explicit HTTP 503 recovery and idempotent
duplicate event IDs. The test server keeps deduplication IDs **only in memory**:
production webhook receivers must persist them across restarts. This is a test
receiver, never a production bot implementation. Its listener is shut down at
the end of the test; it does not keep running or perform background monitoring.

The forward-only Alembic revision is b9af0263d1e8, continuing the restored
PasarGuard history. Do not remove the separate legacy firewall or redirect
production subscribers until the actual receiver and external clients have
been validated in an authorized staging cutover.

### Automatic retry and visibility for device event webhooks

Device events are persisted in subscription_device_events before delivery.
The initial HTTP delivery is best-effort after the HWID transaction commits.
WayLane's existing scheduler-role APScheduler job (retry_device_webhooks)
runs every 30 seconds and processes at most 25 due events per pass,
with up to four concurrent HTTP requests.
API workers do not need another monitor or separate firewall service.

Failed deliveries retain status=failed, exact attempt count, sanitized
last_error and next_attempt_at with exponential backoff: 30, 60, 120,
240 seconds and so on, capped at one hour. When the recipient recovers,
the next due scheduler pass resends the original event ID. Receivers must
durably deduplicate IDs, since an HTTP acknowledgment can be lost.

A sending event carries an attempt-specific lease expiring in 15 seconds.
After a process crash, another scheduler pass can reclaim that lease.
Atomic DB fencing prevents the stale worker from overwriting the new
result. Delivery is at-least-once, not exactly-once.

After 10 attempts, an event receives status=exhausted and is not silently
discarded. Admins can inspect event status, sanitized failure and next
retry time under Subscriptions > Access > Devices and events, or
GET /api/subscription-firewall/device-events.
GET /api/subscription-firewall/device-events/summary provides counts.
POST /api/subscription-firewall/retry-device-events is the manual
one-shot replay for pending/failed events, bypassing the delay but never
the 10-attempt limit. Only an explicit admin action
POST /api/subscription-firewall/device-events/{event_id}/requeue
can reset an exhausted event after investigating the recipient.
Do not put webhook credentials or raw device payloads in logs.

Automated retry is inactive when webhook_enabled is false. Previously
queued events remain durable until delivery is enabled again.
Events that were never recorded because the panel itself was offline
cannot be recovered from the outbox; that requires device-state
reconciliation with the authoritative database/source.

The forward Alembic migration c7e90b84a126 adds next_attempt_at and
the due-events index without rewriting the PasarGuard migration chain.
Legacy failed rows with NULL timestamps become immediately due;
previously exhausted 10-attempt failures remain available for manual
requeue.

## Reusable Xray core presets: REALITY, VLESS Encryption and routing

The Cores page exposes a reusable preset editor for Xray core configs:

- REALITY preset: validated x25519 private key and derived public key, shortIds,
  optional ML-DSA65 seed/verify. The private key and seed are encrypted with
  the deployment's existing WAYLANE_TLS_SECRET_KEY (Fernet); API/list responses
  return only public metadata and IDs.
- VLESS Encryption preset: the paired Xray vlessenc server decryption and
  client encryption fields. Only the server decryption is encrypted at rest;
  the client encryption string is used for subscription generation. VMess
  does not have the same server/client vlessenc key-pair contract.
- Routing preset: JSON routing rules, balancers and strategy, separate from
  core-specific outbound definitions. A binding verifies that named outbound
  tags exist before saving the shared routing template.

Core bindings target one existing core/inbound tag (or __routing__ for
whole-core routing). Applying a binding replaces inline secret fields in
core_configs.config with a preset reference plus public metadata. Xray core
manager and public REST endpoints never require the managed REALITY private
key or server-side VLESS decryption value; they remain inside the encrypted
presets table. Only at the node Start RPC boundary are encrypted keys
materialized into an ephemeral Xray JSON payload. As with managed TLS
certificates, DO NOT log or retain that payload.

Preset rotation updates bound cores' public projections, but deliberately
does not restart live nodes. After reviewing the impact, use an explicit
core/node restart action to deploy changed server credentials. Key rotation
can break clients if they have not yet refreshed their subscriptions: schedule
a coordinated rollout. Referenced presets cannot be deleted while bound.
Changing a managed core to a different backend is blocked until bindings
are deliberately removed/migrated. The first version supports replacing
bindings, not removing the managed references independently of their cores.

Migration a4b9d8e31f20 extends the restored PasarGuard/WayLane Alembic
chain. No automatic changes are applied to existing core configurations:
they retain their previous inline settings until an administrator explicitly
binds a preset. New secrets require WAYLANE_TLS_SECRET_KEY on every WayLane
backend process that materializes Xray configs.

## Read-only business statistics (PasarGuard issue #582)

WayLane offers an owner-only business analytics dashboard with four primary
views: General, Nodes and speeds, User traffic, Devices. The specification
originates from https://github.com/PasarGuard/panel/issues/582, adapted to the
requirement that no existing database schema or telemetry collector may change.
CPU, RAM and disk panels are not duplicated: Grafana owns resource monitoring.
Existing operational metrics and exporters remain unchanged.

Backend routes under /api/business-analytics read existing tables only:
- /catalog — node and user names/status for filters.
- /matrix — per-user/per-node total traffic from node_user_usages; filter
  by user, node, status, time range or lifetime, and exclude bridge IDs.
  It supports node to users and user to nodes; limit 1,500 relationships.
- /traffic-series — when a user or node is selected, a time-series for the
  12 highest-traffic related nodes/users, using existing 10-minute aggregate
  user-node history samples (total bytes only).
- /nodes — hourly/daily directional node_usages samples. When bridge users
  are excluded, totals derive from node_user_usages and directional values
  are explicitly unavailable; limit 8,000 buckets.
- /devices — current HWID systems, models, OS versions and last-used time,
  plus User-Agent counts of subscription refreshes in a selected period.
- For current aggregate and per-node speeds, the UI calls the existing
  /api/nodes/realtime_stats endpoint and sums current inbound/outbound
  bytes/second into Mbps. The UI refreshes only while the page is open
  and visible, every 15 seconds. No new collectors or jobs are installed.

Period filters offer 24 hours, 7/30/90 days, custom timezone-aware bounds
and lifetime totals for the user/node matrix. Historical time series have
a maximum span of 366 days; the all-time selection on the graph falls back
to the most recent 90 days. Node colors and temporary bridge/node exclusions
live only in the administrator browser's local storage, never the database.
Access is owner-only because user names/HWID details span admin scopes.

Source limitations: node_user_usages retains only aggregate used_traffic per
user/node/time bucket and cannot yield accurate per-user upload/download.
These aggregates must not be confused with directional node_usages or live
network speed. No retention setting, migration, data write, polling job, or
telemetry collection change is involved. Deleted users/nodes may be missing
from the historical joins due to existing cascades. The issue's future
inbound-to-outbound path tracing is not implemented in this read-only scope.

### Optional external Core-managed commercial subscriptions

Native `/sub/<UUIDv4>.<access-code>` responses for subscriptions with
`entitlement_revision > 0` or `policy_revision > 0` require a fresh signed
`204` authorization from the VPN Core private service receiver. A denied
subscription returns `403`, and invalid signing, missing config, redirects or
transport failures return `503` without a configuration. No allow responses
are cached. All native token surfaces share the same validation boundary,
including HTML/HEAD/info/raw/apps/usage and explicit client formats.

Set `WAYLANE_CORE_AUTHORIZATION_URL` to the approved private receiver and
reuse the existing `WAYLANE_DEVICE_WEBHOOK_SECRET` (separate HMAC purpose).
No external authorization receiver is configured by default for KobaProduction
WayLane. Standalone subscriptions use zero-revision admission without a
Core dependency. If an operator explicitly connects an external commercial
Core, its signing/receiver contract must be validated independently.
