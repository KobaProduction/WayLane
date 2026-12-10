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
`core_id`. Xray is always registered; AWG and the experimental BlazeCore
private SOCKS5 driver are registered on Linux amd64. DEV and PROD use the same feature contract.
The capability advertises implemented command support, not host/runtime or
VPN traffic acceptance. Only an authorized explicit desired command starts
an AWG Core; enrollment never starts one by itself.

AmneziaWG 3.1 and plain WireGuard share the AWG driver and private UAPI.
Plain WireGuard profiles cannot contain AWG obfuscation parameters. Peer
and server private keys never appear in Docker CLI arguments.

Peer `endpoint` is optional and accepts a literal IPv4:port or bracketed
IPv6:port, validated by Backend and Node before the private UAPI request.
The new `awg.peer.endpoint.v1` capability is required for these profiles;
endpoint-free profiles retain the existing protocol. DNS names and scope zones
are not accepted. Do not downgrade a Node with persisted endpoint profiles.
Endpoint changes use the existing complete peer-set reconfigure, not a Core
restart. This does not install routes, policy rules, NAT or TProxy rules.

The driver has independent persisted generations, last accepted configuration,
result status, peer replacement and owned-container stop/recovery. The child
requires NET_ADMIN in its private rootless user namespace and /dev/net/tun.
An already-used host interface name or privileged UDP port is rejected
before any child launch. A matching private UAPI socket is required for
health; interface identity, port, MTU and address changes require an
explicit restart. No existing host VPN, global privilege or firewall
setting is modified by Node enrollment.

The pinned Linux amd64 image and control driver are source-tested.
Host networking by itself does not grant NET_ADMIN in the physical host
network namespace. TUN creation, routing, UDP peer handshake, and actual
client traffic remain mandatory live acceptance on the selected DEV host;
do not weaken the outer Agent isolation to make AWG start. Plain WireGuard
and AWG require their own data-plane tests. The AWG image provenance is
documented in LICENSE.AMNEZIAWG (https://github.com/amnezia-vpn/amneziawg-go).

The Node initiates the single outbound binary-Protobuf WSS to Panel.
Node identity and Core state persist across updates. Agent controls Node
image lifetime only, through its local versioned Unix socket. See
shared/contracts/NODE_CONTROL.md, services/agent/README.md and
deploy/node/README.md. Live RootlessKit TUN/UDP client testing is pending.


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

### Native BlazeCore JSON editor

The operator can edit bounded native BlazeCore JSON through Monaco/Ace
in the existing Node UI, including templated Reality/TLS, Hysteria2/QUIC,
WireGuard/AmneziaWG, outbound proxy chains, and native client groups with
round-robin, selector or URL-test policies. Inline named PEM data is allowed;
references to arbitrary files, host TUN configuration and global kernel
routing settings are excluded. The editor is not an Xray converter: the
operator-owned graph is encrypted at rest in WayLane PostgreSQL and delivered
only through the bilateral `blazecore.native-config.v1` WSS capability.
Expanded listener types, routing groups and inline PEMs require the additional
`blazecore.native-config.v2` capability on both sides; old Node images keep
their existing restricted editor until explicitly replaced.
Backend and Node separately validate ownership and socket collisions; Node
runs the selected immutable BlazeCore binary's native preflight before CAS
reload. Templates contain placeholders and must be completed by the operator.
Only the editor's explicitly authorized GET reveals credentials; ordinary Node
metadata contains no decrypted JSON. The Node retains ownership of private
management API, TLS material, granted subscriber identities and rollback.
This source feature does not imply a deployed compatible Node image,
subscribers assigned to managed XHTTP, or accepted public VPN traffic.
Details and current constraints: [Node Control](../../shared/contracts/NODE_CONTROL.md).
