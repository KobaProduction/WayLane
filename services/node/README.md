# Replaceable WayLane Node

The Node is not the installed Agent. The stable
[Agent](../agent/README.md) owns private rootless Docker and deploys or
updates Node as a separate image through a fixed local Unix API.
Node owns the outbound WSS/Protobuf connection and its VPN Core children.
It uses the Agent-owned rootless Docker socket and never starts a
second daemon. Changing a Node version does not restart Agent.

Node and all VPN Cores use host networking on rootless Docker >=29.5,
under an outer Agent with Linux host networking. RootlessKit uses the
native `--detach-netns` mode with its private `slirp4netns` daemon network:
Docker `--network host` on Engine 29.5+ then joins the *physical* host
network, without RootlessKit per-port forwarding. The *inner* Node process
uses container UID 0 inside its isolated rootless user namespace: that UID
maps to the **outer non-root Agent UID 1000**, never host root. Running the
inner Node as UID 1000 instead maps to a subordinate UID and cannot access
the private 0700 Agent state volume or Docker socket. Agent enforces
`--cap-drop ALL`, `no-new-privileges` and a read-only root filesystem;
Node startup rejects a rootful UID map or unexpected effective capabilities.
Do **not** weaken the private mounts to world-readable permissions.
Core TCP/UDP listen ports can be changed dynamically without editing Compose
or restarting Agent.
Rootless privileged ports below 1024 and real external traffic acceptance
still require separate verification.

The internal `coreDriver` dispatches desired-state Protobuf commands by exact
`core_id`. Xray is always registered; BlazeCore is registered on Linux amd64.
These are the only standalone managed cores. DEV and PROD use the same
feature contract. Registration advertises implemented control operations,
not host runtime or traffic acceptance. Enrollment never starts a Core.

The previous standalone AmneziaWG/WireGuard driver is retired. Coordinate
with the Panel so it does not dispatch retired desired records before
upgrading a Node. The Node upgrade does not stop or delete any old child,
private state, or operator data. Any cleanup of an existing retired child
requires a separately authorized operator action. Native protocol support
within Xray or BlazeCore is independent of standalone driver availability.
The historical upstream notice remains in [LICENSE.AMNEZIAWG](LICENSE.AMNEZIAWG).

The Node initiates the single outbound binary-Protobuf WSS to Panel.
Node identity and Core state persist across updates. Agent controls Node
image lifetime only, through its local versioned Unix socket. See
shared/contracts/NODE_CONTROL.md, services/agent/README.md and
deploy/node/README.md. Live RootlessKit TUN/UDP client testing is pending.


### Subscription connections

After negotiating `core.connections.v1`, Node samples each running generation
every five seconds on the existing binary WSS. Xray reports distinct active
IPs and recent UUID-attributed access events from the local log tail.
BlazeCore reports authenticated active session counts from inbound access,
including tagged scopes. Its Clash flow metadata does not identify a
subscription. Never join these sources by inferred IP or timing.

The panel scopes SSE by node, engine, generation and administrator permissions.
It expires online data after 20 seconds and retains at most 200 recent
events per generation for 15 minutes in Valkey (or a bounded single-process
cache). The journal is a diagnostic sample. Brief sessions between samples
may be missed. Never use these observations for billing.

### Read-only Xray StatsService (Issue #21)

Read-only Xray traffic observations are built into every Node.
Node materializes private StatsService, stats and per-level user counters
when configuring Xray, preserving unrelated policy fields. The existing
authenticated binary WSS carries UUID-first cumulative byte observations;
the Node never passes `-reset=true`. A missing child or failed stats query
does not interrupt heartbeat. Existing Xray configurations without the
required stats/policy fields may need an explicit Core restart; do not
restart them automatically during Node update. Backend usage cursors remain
diagnostic until the separately accepted commercial billing contract applies.
New Xray children listen for local Handler/Routing/StatsService commands on
`/run/waylane-xray/control.sock`, inside a child-private mode-0700 tmpfs.
No host TCP control port is allocated. Two Node installations on the same
physical host can use the same private pathname without sharing counters or
handlers. Local CLI calls derive their target from the materialized runtime
config. Existing children with the former reserved `127.0.0.1:10085` API
remain compatible until an explicit Core replacement; a Node upgrade or
live reconfiguration never implicitly restarts or changes that child.
Statistics are skipped during desired-state mutations, not during heartbeat.
An explicit replacement validates the new private control API before reporting
running; the existing rollback configuration keeps its original endpoint.

### Automatic Node image versions and independent installation

A validated push modifying `services/node/**` on `main` automatically builds
and publishes the next immutable Node release. GitHub Actions increments the
**minor** component (`0.1`, `0.2`, `0.3`, etc.), without dates, build counters
or a patch field. The major is maintained in `services/node/VERSION_MAJOR`;
changing it explicitly starts that major at `.0`. Historic three-component
release tags remain available for provenance and rollback, but new releases
use only `node-vMAJOR.MINOR`. The Git tag is created **after** the OCI image,
Linux/amd64 release receipt and CI checks have passed; a rerun of an already
released source commit does not increment the version again. GitHub-created
tags are not used to trigger a second publishing workflow.

Publishing a version is **not** installing it on any Node. Panel-driven
installation pins the OCI digest and replaces only the inner Node container;
the stable Agent, enrollment, private volumes and Xray/BlazeCore children
remain independently owned.

### Explicit Node image releases and reconnect (independent of Agent and Cores)

The operator selects an immutable Node digest from official GHCR or a registry
saved **on this Node's Panel record**. Each Node may have different custom
repositories and credentials; these do not come from deployment ENV. Backend queues an independent `node_action` generation on the
single authenticated Protobuf WSS. The running Node sends an idempotent
private Unix request to the stable Agent and reports sanitized progress over
that same WSS. When the old Node is replaced its WSS will disconnect; the new
Node reauthenticates, reports Agent progress and confirms readiness locally.
Agent persists the job and rolls back on a missing new WSS confirmation. The
outer Agent, Xray and other child Cores are not recreated as part of the Node
image upgrade. A separate explicit `reconnect` action closes/reopens the WSS
without restarting the Node container. No timer automatically upgrades any
component, and Core image updates remain independent.


### Experimental BlazeCore (Issue #26)

The independent driver supports private SOCKS5 and managed VLESS profiles,
including pinned Stable 0.1.3. Linux amd64 Nodes advertise the existing
BlazeCore capabilities plus `blazecore.release-selection.v1`. The Node
pulls explicitly selected official Stable/Nightly immutable OCI digests, with
no local BlazeCore compilation. A different digest requires bilateral release
selection capability, native config preflight and authenticated local Management
API readiness; unsupported releases fail closed. Switching is manual
stop/deploy, with group/profile reapplication and new subscriber lease
confirmation. Existing Node versions cannot receive Nightly desired state.
The Node generates the bearer locally and checks authenticated runtime/access
readiness in addition to the SOCKS greeting. The Go adapter provides local
CAS reload, grant mutations and exact cumulative snapshots.
The separate blazecore.access.v1 capability enables private group-derived
lease reconciliation over existing WSS. Node validates the lifecycle
generation, native epoch/revision and bounded absolute expiry; it never
persists credentials or extends leases locally. Diagnostic snapshots preserve
exact decimal uint64 counters. Explicit opt-in group binding is required;
no public listener or billing is enabled on enrollment. The separate
blazecore.profile.v1 capability adds an explicitly configured managed
VLESS/VMess/Trojan TCP/TLS profile, native preflight, durable revision/hash
journal and private API reload with rollback/uncertainty handling. TLS
secrets are hydrated from Backend presets only into private config files.
Public profiles and billing must remain disabled until live acceptance;
stop clears the profile and group binding. Do not downgrade both Panel and
Node while a public profile is active. Explicit lifecycle generations remain
independent from profile revisions.
See the [shared control contract](../../shared/contracts/NODE_CONTROL.md#experimental-blazecore-waylane-26).
The official OCI binary passed native JSON, managed VLESS, reload, revoke,
counter, WSS lease replacement, reconnect, expiry and restart tests. Actual private Rootless Docker acceptance and
Node release remain distinct gates.

### Explicit host TUN device handoff (operator-controlled)

The Node may pass the `/dev/net/tun` character device into its managed
BlazeCore child **only** when the Node's existing private state directory
contains an exact, mode-0600 `blazecore-tun-device.json` regular file:

```json
{"schema":"waylane.blazecore.tun-device.v1","device_name":"wl-example"}
```

Missing policy leaves the current child unchanged; malformed, readable-by-others,
or unexpected policy content rejects Core startup. The policy's device name is
an operator inventory label, **not** an interface ACL. The child retains
`--cap-drop ALL`, `no-new-privileges`, a read-only root filesystem and rootless
Docker. The private Docker daemon must already expose `/dev/net/tun` to the
outer non-root Agent. The Node does not grant physical-host `NET_ADMIN`, create
a persistent TUN, add host IP routes, modify firewall policy or publish VPN ports.

This is a low-level handoff prerequisite, **not** working LAN forwarding.
The current native profile editor still rejects TUN entries, and any future
packet ingress must have a separate reviewed config/Node validation contract,
site-owned TUN lifecycle, exact source/return routes, tested packet traffic and
rollback. An existing healthy kernel site-to-site service must not be stopped
merely because the device was mounted. A Node image update does not recreate
its already-running BlazeCore child; enabling this mapping requires an explicit
Core lifecycle change after validating the service owner and previous profile.

### Native BlazeCore JSON editor

The operator can edit bounded native BlazeCore JSON through Monaco/Ace
in the existing Node UI, including templated Reality/TLS, Hysteria2/QUIC,
native WireGuard, outbound proxy chains, and native client groups with
round-robin, selector or URL-test policies. Inline named PEM data is allowed;
references to arbitrary files, host TUN configuration and global kernel
routing settings are excluded. The editor is not an Xray converter: the
operator-owned graph is encrypted at rest in WayLane PostgreSQL and delivered
through the single bilateral `blazecore.native-config` WSS capability.
All supported operator entries use one validation and application contract;
there is no legacy subset or version-based fallback.
Backend and Node separately validate ownership and socket collisions; Node
runs the selected immutable BlazeCore binary's native preflight before CAS
reload. Templates contain placeholders and must be completed by the operator.
Only the editor's explicitly authorized GET reveals credentials; ordinary Node
metadata contains no decrypted JSON. The Node retains ownership of private
management API, TLS material, granted subscriber identities and rollback.
This source feature does not imply a deployed compatible Node image,
subscribers assigned to managed XHTTP, or accepted public VPN traffic.
Details and current constraints: [Node Control](../../shared/contracts/NODE_CONTROL.md).
