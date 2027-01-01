# WayLane Node control v1 — binary WebSocket + Protobuf

An installation has a stable **Agent** (owns private rootless Docker,
Node installation, upgrades and recovery) and a replaceable **Node** (owns
one outbound Panel WSS and manages separate VPN Cores). Outer Compose
contains only bootstrap plus Agent; Node and Cores are inner containers.
Agent has no VPN key material. The Agent local management API is a private
Unix socket v1, not an additional Panel transport or network listener.

## Responsibility and upgrade boundary

WayLane Panel owns intent. It validates editor documents, selects releases,
allocates addresses and routes, and computes the exact set of grants and
their deadlines. Policy changes use the existing commands whenever possible.

Node owns local execution evidence. It checks command framing, current
identity, expiry and revision, protects private resources and foreign keys,
uses the selected Core's native checker, and reconciles or rolls back failed
writes. It only reports fields understood by the Panel. Additional fields
in private Core responses are ignored. Missing or incompatible evidence
cannot establish success. A new required behavior needs an explicit
capability. Never proxy arbitrary Panel-supplied management requests.

Agent owns the rootless runtime and Node process lifecycle. Neither a new
Core feature nor a Panel policy requires an Agent update. A Node update is
needed only for changes to execution, its local adapters or its own fixes.

Document profile check and reload may carry `required_capabilities` alongside
`document`. The Panel derives this map from the compiled configuration.
For static HTTP, SOCKS and Mixed user lists it requires `{"proxy_users": 1}`.
Node checks exact integer versions on the active generation's authenticated
`GET /v1/runtime/capabilities` before applying the profile. A missing field
or failed request rejects the operation. Older executors reject the unknown
command field. Scratch image validation alone cannot prove runtime support.

## Transport: one outbound WSS session

The sole control transport is an authenticated **WebSocket with binary
Protobuf frames**, using the checked-in message schema
`shared/contracts/proto/waylane/control/v1/control.proto`.
The control socket is reached at
`wss://<control-panel-host>[:port]/api/node-control/control/ws?node_uuid=<uuid>`.
It requires subprotocol `waylane.pb.v1`; text frames and unrecognized
subprotocols are rejected. The Node derives this URL from the single
`CONTROL_PANEL_URL=https://<control-panel-host>[:port]`.

The Node establishes the connection. It is **full duplex**: the Panel can
push commands at any time over the active session; the Node sends
telemetry, acknowledgements, results and heartbeats over the same session.
No separate inbound connection, gRPC listener, system Docker socket or
published Node management port is required. An offline Node is unreachable
until it reconnects; the Panel retains durable desired state for replay.

Discovery enrollment uses an HTTPS request before the binary channel is
opened. The registered Node presents its individual secret as an
`X-Node-Secret` header, and the server verifies its approved identity
before accepting the WebSocket.

No gRPC Node control RPC, alternative transport selector, plaintext
remote WebSocket, text/JSON control frames, SSE, HTTP desired polling or
legacy credential aliases are supported. All Panel origins require verified
HTTPS/WSS, including DEV. Local wire tests use a trusted test CA, not a bypass.

## Wire semantics

Every Protobuf `Envelope` carries protocol_version, node_uuid,
message_id, kind, optional core_id, generation, operation, typed Struct
payload, status and redacted error_code. Maximum frame size: 2 MiB.
The control session supports:

- `hello → hello_ack`: authenticated session establishment
- `desired`: Panel → Node desired core generation/configuration
- `result → ack`: Node → Panel application result and acknowledgement
- `telemetry`: Node → Panel host/runtime metrics
- `ping → pong`: application-level liveness during idle periods

Bounded server queues protect memory. The Node persists its applied
generation; repeated commands after reconnect must not execute again.
Unknown versions/cores, stale generations, wrong identities, revoked
credentials and text frames are rejected. Core operations are scoped to
Xray and BlazeCore. The Node advertises capabilities independently of DEV/PROD
origin; the Panel sends only explicitly authorized desired generations to an
approved Node with the corresponding current-session capability. Enrollment
does not start a Core. The control channel never carries client VPN traffic
and does not publish child Core TCP/UDP ports.

The former standalone WireGuard/AmneziaWG driver used `awg/default` and the
`awg.protobuf.binary` and `awg.peer.endpoint.v1` capability strings. These
identifiers are retired, not reassigned. The common Protobuf envelope is
unchanged. Roll out the Panel before the matching Node so obsolete operations
are not dispatched on reconnect. A structurally valid legacy result from an
older Node receives a stale acknowledgement; it does not update runtime state.
Stored legacy records are not converted or removed. Native WireGuard/AmneziaWG
protocol settings of a supported Core are independent from this retired lifecycle.


## Optional subscription admission for autonomous Xray inbounds

The Core Editor's *public* desired-state JSON is never an entitlement source.
An administrator must explicitly opt an approved Xray Node inbound into
WayLane-managed admission (`/api/node-registry/nodes/{node_uuid}/xray/managed-inbounds/{tag}`).
This is supported only for VLESS, VMess and Trojan, with a registered inbound
in the subscription Groups catalog and an initially empty manual client list.
SOCKS/HTTP test proxies are not enrolled implicitly.

The Panel computes client identities at authenticated binary WSS delivery
from the current durable `Subscription.uuid` and entitlement, group membership,
status, expiry, usage limit and administrator policy. The Xray-specific
`client.email` is always the **canonical subscription UUID**, never a
contact email. Raw client secrets are assembled only in memory for the WSS
`desired` payload; the stored Xray desired config and Node registry read API
contain no injected managed accounts. Subscription writes enqueue new Xray
generations (live reconfigure where supported); stopped Nodes remain stopped.
The WSS result/ack confirms Core configuration acceptance, **not** measured
VPN ingress, paid usage accounting, subscriber traffic or billing correctness.
Those require separate StatsService and ingress acceptance.

Source readiness is **not runtime acceptance**; do not enable this control on
production Nodes until the matching Backend migration and Node version are
validated, including revocation and reconnect under actual client traffic.


## Read-only cumulative Xray traffic observations (not billing)

The existing binary WSS permits an authenticated Node to send a Protobuf
`Envelope(kind="usage", core_id="xray/default", generation=0)` after it
advertises `xray.protobuf.binary` and `xray.stats.readonly` in that session.
The read-only driver is built into the Node and is not controlled by an ENV
flag. Node deployments themselves remain manual.
`payload` is a
Struct with `epoch` (Docker Xray container's RFC3339 StartedAt timestamp) and
bounded `samples`: each sample contains canonical UUIDv4 `subscription_uuid`,
`uplink` and `downlink` cumulative bytes (exact integers, at most 2^53-1).
The Node reads *only* its private child Xray StatsService through a bounded
Docker exec using `xray api statsquery -pattern user>>> -reset=false`. A
missing StatsService or absent counters must not terminate the WSS heartbeat.
No public StatsService port, separate gRPC connection or text frame is added.

The Backend deduplicates consecutive and repeated reports in
`node_agent_xray_usage_cursors` by `(node_uuid, subscription_uuid)` and newer
Xray epoch. Observations from sessions without the negotiated capability, unknown subscriptions,
older epochs or ambiguous counter resets are ignored rather than billed or
allowed to tear down the control channel. The admin read endpoint
`GET /api/node-registry/nodes/{node_uuid}/xray/usage` explicitly reports
`billing_authoritative=false`; total byte counters are encoded as decimal
strings to preserve 64-bit accuracy in JavaScript.

Quota accounting is always active. For Xray,
each (Node, Subscription) cursor receives a first baseline without back
billing; subsequent cumulative deltas update `Subscription.used_traffic`
and the owning `Admin.used_traffic` in one database transaction.
Idempotent retries, old process epochs and counter resets cannot charge the
same recorded bytes twice. A quota crossing queues a new desired generation
inside the same transaction. Any unowned subscription UUID is never billed.

`node_agent_xray_usage_hours` records per-hour observations by UUID
without a legacy numeric Node ID. Its time bucket represents receipt of
incremental StatsService counters, not the precise moment of client traffic.
These new hourly aggregates are separate from historical PasarGuard traffic.

**Built-in counters:** Node materializes Xray `stats: {}` and per-level
`statsUserUplink=true`, `statsUserDownlink=true` while preserving unrelated
policy. Applying new policy to an existing Core may require a deliberate Xray restart. Source tests do not prove counters are
collecting. Commercial usage updates are gated and do not alter entitlement;
without the separately accepted commercial billing setting, the entire stream remains read-only.
Real-traffic correctness, quota enforcement and multi-Node reconciliation
remain separate deployment acceptance gates.

## Core power and lost receipts

The Panel and Node negotiate `core.runtime.v1` and `core.power.v2` for
`disable` and `enable`. A v1-only Node needs a manual Node update for these
two actions. Restart of an already running child remains a runtime command.
Disabling retains the owned child, mounted configuration, image, assignment
and applied generation. A detached assignment restored after a failed switch
requires installation through a new switch before it can serve traffic.

Automatic Xray subscription changes are deferred while disabled or changing
power. The Panel materializes current admission at dispatch of `enable`, using
the same bounded projection as `sync_users` with both generations equal to
the installed generation. The command mailbox stores no credentials. Before
starting the stopped child, Node checks the installed image and verifies
that only accounts on the managed inbound tags changed. A failed projection
or validation leaves the child stopped. BlazeCore checks its profile revision
and reports fresh readiness before lease reconciliation.

Before calling Docker the Node records the operation UUID, action, generation
and child ID in a private per-engine file. After reconnect the Panel may send
`observe_disable` or `observe_enable` for a sent command on the same applied
generation, even when its UI deadline has elapsed. This query includes the
original operation UUID and BlazeCore revision where applicable. It never
reissues a start, stop or restart. Node checks the recorded attempt, ownership
and actual Docker state, including API readiness for a running child. The
`core_command_result` names the original action and UUID. A superseded or
wrong-generation receipt cannot change the active assignment.

If startup or readiness fails during the original enable, Node stops that
exact container and checks that it exited. When it cannot confirm shutdown,
it returns `unconfirmed`. The Panel retains the sent command and requests
another read-only observation after 15 seconds or on a new session. The
observation confirms readiness or a stopped child without replaying a start.
The same retry applies after a stop if Docker cannot confirm the resulting
state. A verified unchanged child terminates the operation as an error.

The [GHCR pull test vectors](ghcr-pull.json) cover the wire contract shared
by Agent and Node. Each independent build validates its own repository
allowlist, grant syntax, Docker Engine request and streamed failure handling.

## Scoped official Core installation

[Core version installation](../../docs/contracts/node-maintenance.md#install-an-official-core-version)
is a per-Node, per-engine operation separate from generic desired configuration
and the private Agent's Node-release command. A release must have a proven
artifact from its engine's official source. Phase requests and receipts are
fenced to the authenticated Node, negotiated engine capability, exact
operation, artifact, running baseline, and reviewed generation. Publication
of an artifact, queueing or staged preparation alone never confirms the
running version. Uncertain cutover or recovery is not auto-activated.

### Preparing a replacement before stopping a Core

Nodes advertising `core.prepare.v1` accept a `core_command` with operation
`prepare`. The Panel resolves the selected release and sends its pinned
image, version and operation ID. A private BlazeCore pull may also receive
a short-lived registry grant on the authenticated stream. The command uses
the target engine's current generation plus one for correlation. It leaves
the desired and applied generations unchanged.

The Node checks the executable version and bootstrap configuration in
isolated containers with networking disabled. It returns the image and
version in a successful `core_command_result`. Within the same session,
the checked bootstrap can be used once for that image and version for up
to five minutes. The serving Core remains active throughout preparation.

Each local version or configuration probe has 30 seconds within the
four-minute command deadline. It carries a unique container name and
an operation label. On interruption the Node allows up to 12 seconds
for a delayed container creation to appear and removes only the exact
Docker ID with both matching name and label. This cleanup cannot extend
an activation permit.

The overview waits for the matching successful receipt and rechecks the
current assignment and selected configuration before requesting a stop.
The replacement still needs to bind its ports and pass startup checks.
A selected saved profile is applied after startup. Existing connections
may close when the previous container stops.

## Experimental BlazeCore (WayLane #26)

The independent Core ID is `blazecore/default`; its base capability is
`blazecore.private-socks.v1` (Linux amd64). The managed Core advertises
`blazecore.management.v1`, `blazecore.access.v1` and
`blazecore.profile.v1` for private admission, accounting and public
TLS profile lifecycle. The bilateral `blazecore.release-selection.v1`
capability allows other immutable official digests beyond Stable 0.1.3.
The bilateral `blazecore.native-config` capability enables
an operator-owned, bounded native JSON editor; it does not convert Xray
configuration or auto-migrate any existing Core. Capabilities are code support, not proof
of runtime readiness or billing acceptance.
Enrollment/telemetry does not create a Core. The stable Agent is unchanged.

- The authorized admin endpoints `GET/PUT /api/node-registry/nodes/{node_uuid}/blazecore`
  require respectively `nodes.read` and `nodes.update_core`. GET reports
  desired/applied generations, last result, image and sanitized error, never
  private runtime files. PUT requires an exact `expected_generation` (0 for
  first deploy), action `deploy` or `stop`, and for deploy an operator-approved
  immutable `ghcr.io/arthurkoba/blazecore@sha256:<digest>` image. The operator
  must verify official Stable/Nightly publication; a syntactically valid digest
  is not evidence of publication. No mutable tag or user-supplied configuration is accepted.
- Backend owns `node_agent_blazecore_desired`, independent from Xray.
  A deploy is allowed only initially or after confirmed stop. Explicit stop
  may supersede a failed or pending command. The publisher requires both
  saved and freshly advertised capability; the result must refer to a
  generation delivered on the authenticated session. Only the matching
  action/generation and whitelisted error code can advance this state.
- The Protobuf desired payload contains configured=true, generation, action
  and, only for deploy, the official image digest and the private managed
  JSON baseline from [blazecore-managed-pilot.json](blazecore-managed-pilot.json).
  Its SOCKS5 and managed VLESS listeners are private Unix sockets. The Node
  generates the management bearer locally; none of these are public ports. The native Stable
  parser accepts JSON as well as YAML; WayLane uses JSON.
- The Node stages private configuration and checks the immutable image's
  reported version (exact 0.1.3 for the original Stable image, semver plus
  optional source revision for other official digests), native CLI validation
  and authenticated local management readiness before launch.
  The child has a fixed owned name and generation label, read-only rootfs,
  dropped capabilities, no-new-privileges, host networking, no host port
  publishing, and only its own config and private socket directory mounted.
  Readiness requires the matching running container and a successful SOCKS5
  greeting on that generation's Unix socket. It does not imply public VPN
  traffic or a full egress test.
- Intent is persisted before side effects. Duplicate commands do not execute
  twice; a conflicting or older generation cannot replace the child. Replay
  checks the previously confirmed runtime; an interrupted action reports
  error and requires a newer explicit stop. Failed startup cleans up only the
  positively identified candidate. Stop removes only the owned child; no
  unrelated Core or volume is changed. Container lifecycle and public
  profile revisions are independent; no automatic image upgrade exists.
  Explicit stop or redeploy clears any group binding and public profile. A disconnected Node
  cannot receive commands; managed leases expire without renewal.

### Stable 0.1.3 managed pilot

The verified Stable index is
`ghcr.io/arthurkoba/blazecore@sha256:dd39f14b937ac842ee9dc280b0d3acd541338b75897a5b50fea21eedde3b14c3`,
source revision `e6faf513bfd32ac6dd34f0d4929df7ab98e11dbe`. The Linux amd64
manifest and its actual binary layer were verified by SHA-256. The binary
reports BlazeCore 0.1.3 and runs on Debian 12 / GLIBC 2.36.
This digest remains the known Stable 0.1.3 compatibility target. Other
immutable official published digests select the same managed baseline and
local Management API; both saved and current-session capabilities must
include `blazecore.management.v1` for any deploy. For another digest
both sides must additionally advertise `blazecore.release-selection.v1`.
No Node build, floating tag, automatic channel update or silent fallback is
permitted. A version switch is a confirmed stop and a new desired generation;
profile and group must be explicitly reapplied and new leases confirmed.

The stable profile adds a private Unix VLESS listener with managed_users=true
and UDP disabled. The Node adds the management listener and random 256-bit
bearer locally, in owner-only generation files (0600), not WSS, DB, logs or
Docker argv. The child uses UID 0 inside Agent-owned rootless Docker, mapping
to the non-root outer Agent owner, with all capabilities dropped. This differs
from the upstream OCI default UID 65532 to preserve private mount access.
The stable config directory is mounted read-only as a directory, so atomic
file replacement remains visible to a future local reload operation.
Readiness requires both the SOCKS handshake and authenticated runtime/access
snapshots with the same epoch. No network management listener is added.

The internal Go adapter implements GET runtime, epoch/generation CAS reload,
GET access snapshots and epoch/revision CAS upsert/revoke/replace. It rejects
unconfirmed receipts and stale writes, preserves decimal uint64 traffic
totals, and never retries ambiguous mutations blindly.

### Private managed admission and diagnostic usage

The new access lane requires all three BlazeCore capabilities on the
authenticated session and stored Node registration, plus a confirmed running
deployment of an accepted managed image. Panel advertises blazecore.access.v1
in hello_ack server_capabilities; Node sends no access messages to a legacy
or downgraded Panel that does not advertise it. It does not itself expose
a public listener or inherit Xray admission.

- `GET/PUT /api/node-registry/nodes/{node_uuid}/blazecore/access` reads or
  explicitly sets one enabled subscription group for the confirmed lifecycle
  generation. PUT requires `nodes.update_core`, `expected_generation` and
  `group_id` (null removes the binding). Deploy/stop clears the binding;
  enrollment never grants access. The existing committed entitlement,
  subscription status, expiry, quota and administrator restrictions are
  reused, with no DEV unpaid-access bypass. Only valid distinct VLESS
  UUIDv4 credentials from the selected group are admitted.
- Node reports `blazecore_access` on the existing binary WSS after successful
  lifecycle acknowledgement, after access reconciliation, and with existing
  telemetry. The envelope carries the confirmed lifecycle generation;
  payload contains epoch, revision, runtime_generation and subjects.
  Subject entries contain subscription_uuid, expires_at (decimal string or
  null), active_sessions, uplink and downlink. Epoch is a UUIDv4; revisions,
  generations inside payloads and counters use decimal strings to preserve
  uint64 precision. No credential appears in a report.
- A managed document with WireGuard or AmneziaWG listeners also requires
  `blazecore.wireguard-peers.v2`, `blazecore.document.v1`, `blazecore.swap.v1`
  and `blazecore.access.v1` for device provisioning. The Panel sends
  `blazecore_sync` with `operation=peers`, the applied lifecycle generation,
  `epoch`, decimal strings `runtime_generation` and `profile_revision`, UUID
  `sync_id`, one-based `part`, total `parts` and a `peers` array. One logical
  snapshot spans 1–8 ordered frames. Each non-final frame carries 512 peers.
  The final frame carries 1–512 peers or zero for a single-frame withdrawal.
  Node buffers one snapshot per WSS reader. Part 1 supersedes an incomplete
  set. Any mismatch of order, size, scope, revision or identity invalidates
  the pending set. Node rechecks expiry before applying the complete set.
  Partial snapshots never change grants or receive an acknowledgement.
  Each entry contains `inbound`,
  `public_key`, `allowed_ips` (1–16 routes) and numeric
  `expires_at` (UTC Unix seconds). The limit is 4096 device/listener pairs
  per Core. Registration reserves capacity under the pool locks. Overflow
  rejects the new binding. An explicit empty array withdraws dynamic peers
  only. Static routes are never reassigned. No device private key crosses WSS.
  Ordinary grants carry host routes. With `blazecore.peer-site.v1`, a
  `site` includes the device revision, endpoint and persistent keepalive.
  Additional site prefixes require a raw IP listener. Panel checks the
  device pool, private network constraints, overlap and endpoint before
  dispatch. Node checks the running server identity and mode against the
  applied document and requires `wireguard_peers_raw_ip: 1` for raw IP grants.
- Node validates scope and base revision before applying the volatile overlay.
  BlazeCore 0.40 advertises `wireguard_peers: 1` on `/v1/runtime/capabilities`.
  Node resolves each unique inbound tag through `GET /v1/wireguard-peers`
  and reads the scoped snapshot at `/v1/wireguard-peers/{server_id}`.
  One POST per changed server combines revocations and upserts against its
  epoch, generation, opaque ID and revision. No profile PUT or restart occurs.
  Only Node-owned public keys are journaled for cleanup. Static and unrelated
  peers remain untouched. After an ambiguous write Node reads back the server
  state. It acknowledges the complete set only after every target converges.
  Its next authenticated access report acknowledges `peer_sync_id` and
  `peer_profile_revision` together with the observed runtime generation.
  Unchanged membership renews after 30 seconds without a configuration reload.
  Membership changes and shorter deadlines bypass the retry delay. A missing
  receipt is retried after five seconds. The lease lasts at most 90 seconds.
  Node enforces expiry locally, including after a rejected profile change or
  unconfirmed stop. After Node restart it removes unknown dynamic grants from
  the matching running process before accepting fresh ones. If the management
  endpoint is unavailable, cleanup retries until ownership can be verified.
  Each retry records the observed generation before writing. A new Core
  epoch clears a pending peer write only after verifying ownership and the
  persisted static document. No old sync ID survives this transition.
  A Node that verifies the persisted document hash against its applied journal
  reports `peer_document_revision` at runtime generation 1. Only a matching
  applied profile can adopt this new epoch. Closed or superseded sessions
  cannot renew readiness. Both heartbeat and access report expire after
  35 seconds for device admission.
  BlazeCore 0.40 itself has no peer deadline. During extended Node downtime
  the running Core may forward until Node recovers and withdraws old grants.
- Panel sends `blazecore_sync` / `operation=replace` against a recently observed
  epoch and revision, with the exact lifecycle generation and complete
  `grants` array. Entries contain subscription_uuid, credential_uuid and
  expires_at (absolute UTC Unix seconds as decimal string). A complete empty
  array revokes all. The native directory is capped at 4096 epoch identities;
  a grant set at 1024. A duplicate credential or over-capacity set fails
  closed rather than silently truncating admission.
- Panel derives leases for at most 90 seconds, capped by the subscription's
  actual expiry. Changed membership/credentials or shorter expiry is
  reconciled using the existing desired publisher. Unchanged confirmed
  leases renew after 30 seconds; reports older than 35 seconds cannot
  renew. Node validates the absolute expiry (maximum 120 seconds ahead),
  ownership, lifecycle generation and current native CAS revision before
  replacing the complete grant set. Node never extends a lease itself.
  A stale or failed command yields a fresh snapshot, not an applied claim.
  Reconnect and a new process epoch reconcile current entitlement from scratch;
  no credentials are persisted in the Node or durable desired payloads.
  Revocation while disconnected is bounded by the outstanding lease, not
  instantaneous. A failed optional diagnostic DB operation prevents renewal
  without terminating the other Core control lanes.
- The additive migration creates `node_agent_blazecore_groups` and
  `node_agent_blazecore_usage`. Only subjects for which Panel has issued a
  grant are eligible for diagnostic observation. Per-node, per-epoch,
  per-subscription cumulative uplink/downlink values are exact decimal
  uint64 strings. Duplicate or decreasing samples do not increase stored
  counters; distinct epochs are retained independently. A row is prepared
  before delivery and becomes visible in the diagnostic usage API only
  after observation. `GET /api/node-registry/nodes/{node_uuid}/blazecore/usage`
  exposes bounded paginated observed rows to `nodes.read`. By default this
  is diagnostic only. Bytes not sampled before a crash or stop can be lost.
  Retention and operational reconciliation remain explicit policy decisions.

Native acceptance using the actual verified 0.1.3 OCI binary covers two VLESS
subjects on one Unix listener, deny before admission, auth, grant replay,
stale revision, invalid/valid config reload, credential rotation and
subject-specific revocation, exact cumulative totals including closed flows,
fail-closed restart and expiry without controller renewal. The native test
also routes grant sets through the existing Go binary WSS dispatcher and
reconciles a new epoch without restarting lifecycle. Run the opt-in Go native
test using the verified binary path in BLAZECORE_TEST_BINARY. Backend tests
cover entitlement/group selection, renewal, stale reports, revocation,
diagnostic accounting and the additive schema. These are isolated acceptance,
not private Rootless Docker / live Panel-to-Node WSS deployment acceptance.

### Operator-managed native JSON editor (bounded, not Xray migration)

The native editor reuses the established Node BlazeCore panel and Monaco/Ace
JSON component. It accepts a bounded array of operator-owned **listeners,
reusable client groups and inline named PEM objects**. The allowed listener
set includes private managed XHTTP, loopback SOCKS/Mixed/HTTP, TLS/REALITY,
Hysteria2 and TUIC over QUIC, WireGuard/AmneziaWG over UDP, and other supported
native encrypted proxy listeners. Reusable `client_group` policies include
round-robin, selector and URL-test; named routes and multi-hop chains can use
those groups. The UI offers editable templates, not usable credentials.
All candidate configurations still pass the actual selected BlazeCore binary's
`check` command before a private CAS reload. A selected image that lacks a
feature rejects its config rather than bypassing preflight. There is no Xray
conversion or separate adapter service.

This editor does **not** own the OS network namespace. Top-level host TUN,
kernel WireGuard profiles, arbitrary global settings, host path-based PEM
reads, control sockets and dynamic subscription admission are not accepted.
The portable WG/AWG packet endpoints and routing groups can be configured
without changing host routes. Replacement of an existing host VPN requires
a separate, tested system-route transition; editor save never takes over or
deletes a host interface.

- The editor requires the Node's current-session `blazecore.native-config`
  and the Panel's corresponding `hello_ack` capability. All operator entries
  share the same validation, transport and application path. The separate
  `GET/PUT /api/node-registry/nodes/{node_uuid}/blazecore/native` endpoints
  require **both** `nodes.update_core` and `cores.update`. Ordinary Node and
  profile reads return at most sanitized listener names/port summaries, not
  credentials or the decrypted native JSON. GET with credentials is only
  performed when the authorized operator explicitly opens the editor and
  replies with `Cache-Control: no-store`; the UI clears its draft on close.
- An update carries exact expected Core lifecycle generation and profile
  revision. The backend locks the running managed Core and profile state,
  validates a bounded 32-entry / 90 KiB JSON payload, rejects reserved
  owner names, privileged listeners, publicly bound local proxies and
  per-transport collisions with existing managed TLS ports, then encrypts the full native
  array at rest with the existing WayLane Fernet vault. The protected JSON is
  never included in normal profile GET, CI fixtures or operator logs. The
  Node receives it only on the already authenticated binary WSS after
  bilateral capability negotiation. No additional key/ENV is introduced.
- The profile retains the existing monotonically revisioned CAS apply and
  rollback journal. Node independently validates the nested graph, owns all
  management sockets/PEM material/grants, builds the candidate alongside
  generated managed entries, runs native CLI preflight and reloads through
  the private local Management API. Uncertain reloads fail closed. A prior
  native graph is never cleared implicitly. An explicit editor update to
  `[]` clears manually configured operator entries while leaving the
  Node-owned baseline intact.
- Saved JSON does not grant subscriptions or change billing automatically.
  Managed XHTTP client admission and subscription rendering remain separate
  integration/acceptance gates; users are not migrated from Xray by opening
  this editor. An updated Node image must be explicitly released and installed
  after source publication before the editor capability can appear.

### Managed inbound ownership

Panel owns the list of supported transport combinations and validates their
settings. Node advertises `blazecore.managed-path.v1` alongside
`blazecore.inbound-access.v1`. It locates a single terminal `managed_users`
marker under an inbound's protocol, following protocol children and unambiguous
single-target maps. It rejects conflicting static identities, markers outside
the selected path and reserved resources. The Core performs native preflight.
Changing a transport option within this structure needs no new Node capability.

The same inbound name scopes grants and reported usage. Static outbound
credentials do not issue grants. Panel checks compatibility before preview
and again before applying a confirmed document. For REALITY with XHTTP it
also accepts the narrower `blazecore.reality-xhttp-access.v1` from Node 0.9.
Node 0.8 cannot apply this combination with managed users.

For the bridge profile Panel accepts TCP, one REALITY target and XHTTP with an absolute
path and mode `auto`, `stream-up` or `packet-up`. Replace the inbound VLESS
`user_id` with `managed_users: true` explicitly. Assign the inbound tag only
to the intended groups. No client host is published by this change.

### Saved-document Hot Swap (JSON v1, local integration)

`blazecore.document.v1` and `blazecore.swap.v1` negotiate the modern
transport, not what the currently running Core can do. A plan requires an
authenticated capability response and a successful, non-mutating document
preview bound to that Core's actual epoch and native generation. A missing
capability rejects the operation; it does not select a legacy conversion,
file reload, restart, image change or another operation.

Panel sends a `blazecore_config` check for exactly one operation ID and
revision-pinned document. The `blazecore_plan_result` returns the operation
ID and a bounded change summary, not the document or private parameters.
Confirmation may send only the same candidate and pinned runtime. The
envelope operation name alone never authorizes file reload. For a confirmed
`swap` that adds, retains or removes a WireGuard `raw_ip` inbound, Node
marks the plan disruptive and activates the checked private file via
epoch/generation-bound POST /v1/runtime/reload. The Core starts with
`--no-reload`. Ordinary swaps use PUT /v1/runtime/config. Neither operation
is a retry path for the other. TLS patches and unchanged plans keep their
existing behavior. Applied status requires a runtime receipt for the expected epoch and generation
transition; a lost acknowledgement is not proof of success.

This capability does not alter the stock Core bootstrap, OCI pins or
already stored native configurations. Existing legacy manual profiles are
separate and cannot be selected as a modern document fallback.

### Managed public TLS profile (local implementation awaiting acceptance)

The profile is independent of the container lifecycle generation.
`GET/PUT /api/node-registry/nodes/{node_uuid}/blazecore/profile` exposes
public configuration and desired/applied revision; write requires
`nodes.update_core` and `cores.update`. A profile has one DNS hostname
and existing TLS preset with a matching unexpired certificate SAN, and up
to three distinct TCP ports (1024–65535) for VLESS, VMess AEAD or Trojan.
An empty ports object disables all public listeners and omits the hostname
and preset. The private pilot remains. No unrestricted native JSON, public
SOCKS, external management port, arbitrary outbound routing, REALITY,
XHTTP, QUIC or TUN configuration is added by this profile. These are
separate protocol/transport integrations.

- The new bilateral `blazecore.profile.v1` capability is advertised in
  Node telemetry and Panel hello_ack. Profile messages use the same
  authenticated binary WSS: `blazecore_config`, operation reload, envelope
  generation = confirmed Core lifecycle, payload = profile revision, host,
  ports and ephemeral certificate/key only when public endpoints are enabled.
  No decrypted TLS key is stored in the profile table or returned by
  administrative reads. The existing encrypted certificate registry is the
  authority; certificate revision changes queue a new profile revision.
- Node builds native JSON with managed_users=true for public TLS listeners
  and owner-only local named PEM data, preflights the candidate with the
  pinned binary, persists intent, atomically replaces config.json in the
  mounted directory, and uses the private runtime epoch/generation CAS
  reload. It confirms the native receipt with a new readiness read, then
  records the revision/hash/epoch/generation locally. Same revision and
  content is idempotent. On rejection it restores the prior on-disk config;
  an ambiguous activation is not reported as applied and requires explicit
  stop/redeploy. Native reload can drain sessions; it is not guaranteed
  seamless. No Agent or Node replacement is involved.
- `blazecore_config_result` contains only the revision and sanitized
  applied/error outcome, native epoch and generation on success.
  Panel accepts only the sent revision of the current lifecycle.
  Lease renewal is withheld until desired/applied profile revision, native
  epoch/generation and current certificate revision agree. The group policy
  stays authoritative. Public VMess/Trojan credentials are added to the
  existing VLESS grant only for enabled protocols; VMess has a 256-key
  native limit. New nonempty grant sets carry the confirmed profile_revision.
  Node rejects mismatches, including downgrade to a Panel without profile
  support. Empty replacement remains a valid revocation.
- Stop or redeploy removes public profile and group binding. Do not downgrade
  both Node and Panel to versions unaware of public profiles while a public
  child is running; explicitly disable/stop it first. No public activation
  occurs on enrollment or upgrade.
- The additive profile migration stores public parameters, TLS preset
  reference, desired/applied revision and native result. The usage table
  retains issued lease expiry/revision/profile revision and matching
  observations, without raw credentials. Issuance is not confirmation.
  The existing subscription generator adds public BlazeCore endpoints
  through its ordinary link, Xray, sing-box and supported Clash builders
  only for current group membership/entitlement, applied profile,
  matching certificate revision, fresh Node observation and confirmed
  unexpired subject lease. Short subscription cache TTL is not admission;
  the Core enforces leases. The cache key uses the canonical subscription
  UUID and credential digest rather than a legacy numeric identity.
- BlazeCore always accounts for traffic. Only
  currently entitled, issued, confirmed-lease subjects are accounted.
  First observations establish a baseline per epoch, repeated cumulative
  samples do not double-charge, and positive deltas are applied atomically
  to technical subscription/admin usage counters with signed-bigint
  bounds. Profile/group/lifecycle transitions reset the baseline.
  No back-billing or tariff/entitlement mutation; quota transitions use
  the existing reconciliation path. The native subject totals combine
  managed protocol flows, not a per-listener charging ledger. Do not
  infer usage from active sessions or from unassigned static peers.
  With bilateral `blazecore.inbound-usage.v1`, each acknowledged scope may
  send up to 4096 total rows across scopes under `usage`. A row is
  [subscription UUID, cumulative upload, cumulative download, lease expiry]
  with decimal strings. The panel verifies the current granted set, profile,
  receipt, generation and lease before recording deltas. First observations
  establish a baseline. No historical estimates are charged.
- Managed WireGuard and AmneziaWG grants and renewals require bilateral
  `blazecore.peer-usage.v1` and a fresh `peer_traffic_ready: true` report
  with no `peer_usage_gap`. Node checks the running Core again before applying
  any nonempty snapshot. Empty withdrawals remain possible without the
  statistics API. The Panel adds `subject_id`
  (subscription UUID), `device_id` and `peer_id` (32 lowercase hex characters)
  to managed tunnel peers. One device may have several peers. A peer identifies
  the device, saved configuration and inbound across key renewals. Node rejects
  unlabelled grants and requires the Core to advertise `traffic_stats: 1`.
  Node walks `POST /v1/traffic` detail pages for the observed epoch and runtime
  generation. Only matching managed WireGuard and AmneziaWG rows measured in
  inner IP bytes qualify. Proxy traffic keeps its existing accounting path.
  An acknowledged access report may contain up to 8192 `peer_usage` rows
  (4096 live peers plus room for a full replacement), within the frame limit,
  [peer ID, detail ID, cumulative uplink, cumulative downlink], all strings.
  The three numeric fields are canonical unsigned decimal strings. A failed
  walk sets `peer_usage_gap` instead of sending partial counters.
  The Panel verifies the session, receipt, lease, epoch and applied profile.
  A newly labelled series starts at zero because the Core creates it on first
  traffic. Further reports advance a durable Node/epoch/detail checkpoint.
  Replays and decreases add no traffic. A withdrawal can carry a final reading
  for a removed peer. Node retains the labels until it sends a complete
  report for that lease. A device label includes its immutable registration
  time, so reusing a database ID cannot transfer traffic between registrations.
  When migrating an installation with accounting previously disabled, the first
  verified snapshot for each existing Node establishes baselines even for
  previously unseen details. A gap does not consume this reset. Existing
  cursors that missed that snapshot rebase when they next appear.
  The Panel verifies scoped proxy grants before applying any peer charge from
  the same report. It commits quotas, peer hours and Node totals before signaling
  presence subscribers. Crashes can lose bytes since the last observation.
- The Node detail BlazeCore tab supplies explicit deploy/stop, TLS profile,
  group opt-in, revision/status and paginated usage.
  RU/EN/FA/ZH translations are included.

These profile, export, UI and accounting changes are local implementation,
not runtime acceptance. The new tests cover validation, profile reload and
rollback, native loopback TLS/VLESS, WSS grants, export, accounting and
migration. Required integrated gates: Backend/Go/Frontend suites, actual
Agent-owned container lifecycle/mount ownership, live WSS, end-to-end
VLESS/VMess/Trojan client traffic, certificate rotation, subscription
formats, lease expiry/restart, billing reconciliation and browser/RBAC
acceptance. Keep public access disabled until these pass.
Upstream contract: [BlazeCore #16](https://github.com/ArthurKoba/BlazeCore/issues/16)
and [Local Management API](https://github.com/ArthurKoba/BlazeCore/blob/stable-0.1.3/docs/src/content/docs/operations/management-api.md).

## Deploy and acceptance

The Panel's existing same-origin reverse proxy must forward
`/api/node-control/control/ws` as a real HTTP/1.1 WebSocket Upgrade
to the backend, with long-lived proxy timeouts and TLS verification.
The backend owns Protobuf interpretation; the Node owns the rootless
Docker daemon. `CONTROL_PANEL_URL` is the **only** externally configured
control address. There is no gRPC endpoint or extra HTTP/2 ingress to
provision for Node control.

Before a first isolated DEV Node pilot verify:
HTTPS enrollment, binary WSS subprotocol negotiation, `hello_ack`,
authentication/revocation, telemetry/host hostname, desired-state push,
result/ack, ping/pong, reconnect and durable generation, and TLS
certificate validation. Real TCP/UDP VPN ingress and core compatibility
must be accepted separately. Never modify existing PasarGuard nodes,
certificates or customer routing as a side effect.

Related work: Issues #13 (VPN parity), #14 (Node lifecycle),
#15 (Node binary control).

## Dynamic Core TCP/UDP ports

The stable Agent outer container runs with Linux host networking. Node and
its rootless Docker 29.5+ child Cores use host networking too. This avoids
static Compose port lists: each Core dynamically binds TCP/UDP ports,
without an Agent restart. Ports below 1024 need a separate unprivileged
binding policy; cloud firewall, IPv6 and VPN client traffic are not
accepted by source/config tests.

## Stable Agent / replaceable Node release protocol

Control always travels as **binary Protobuf on the same authenticated Node WSS**:

- Backend `node_agent_operations` stores one operator-selected operation per
  Node with `operation_id` (UUIDv4), monotonic `generation`, `action` (`update`
  or `reconnect`), pinned approved `image`, `status`, `phase`, percentage and
  sanitized error code. Percentage marks lifecycle milestones, not actual
  downloaded image bytes. Admin endpoints are under `/api/node-registry/nodes/{uuid}/operation`.
- Only a Node currently advertising `node.release.v1` may receive
  `Envelope(kind="node_action",core_id="node/runtime", operation="update")`.
  The payload includes the same UUID operation ID and exact immutable image.
  The Node uses `/var/lib/waylane-agent/control/agent.sock`, not another
  network API or host Docker socket, to ask the stable Agent to update the
  **inner Node container only**.
- The Agent keeps a private operation journal, pulls before cutover, stages
  and replaces the Node, then waits for the new process to authenticate WSS.
  Successful container start is only `awaiting_wss` (85%), not success. On
  timeout or interruption, previous image selection is restored and the
  failure/rollback recorded. A restored previous image also must verify WSS
before the rollback is called successful; otherwise the terminal error is
`rollback_unverified`. If the entire operation remains unresolved beyond
10 minutes, Backend marks it `node_report_timeout` and permits a new explicit
operator action, never infinite retry. `node_action_report` carries sanitized status,
  percent, phase, previous image and code without Docker command output.
  Repeated commands with the same UUID are idempotent. The Backend rejects
  stale generations and terminal-state downgrade reports.
- `reconnect` is a separate `node_action` that gracefully closes the existing
  WSS connection; a *new authenticated hello* confirms completion. No Node or
  VPN Core process is restarted for reconnect.
- The outer Agent has a **different, manual orchestrator-controlled** update
  lifecycle. Neither this protocol nor regular Git pushes replace it. The
  Node GHCR package is automatically versioned and published from validated
  Node changes on `main` as `node-vMAJOR.MINOR`. A published package is never
  automatically activated in a running Node installation.

A real release must verify Node heartbeat, private rootless Docker health,
Xray traffic on the existing SOCKS5 test and preservation of identity/volumes.
No automatic periodic update check, background agent self-updater or exposed
Agent TCP listener is introduced.
