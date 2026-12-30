# WayLane Node — Git-backed deployment sources

**Each installation has exactly two outer Compose services:** a privileged
one-shot bootstrap plus the stable non-root Agent. Agent starts embedded
rootless Docker and supervises a separately updatable Node image. Node owns
Panel WSS and manages its inner VPN Core containers. There is no extra outer
Node service or system Docker socket. Classic and Discovery are independent
registration options under this same runtime.

| Mode | Entrypoint | Enrollment |
| --- | --- | --- |
| Discovery | [discovery/](discovery/) | Invitation + approval |
| Classic | [classic/](classic/) | Panel-issued individual Node token |

Each mode has generic and Coolify Compose manifests.

## Source, build and deployment boundary

- GitHub repository: `KobaProduction/WayLane`; use an explicitly accepted
  and pinned source revision for a disposable development pilot. Source
  changes are validated locally and pushed directly to `main` according
  to the root `AGENTS.md`; no PR/merge is required by default. Node
  deployments remain manual and independently approved.
- Build context: **monorepo root**; Dockerfiles are
  `services/agent/bootstrap.Dockerfile` and
  `services/agent/agent.Dockerfile`. Coolify builds directly from Git.
  No Docker registry publication, prerelease tag or external standalone
  Node repository is needed for the first pilot.
- Coolify Base Directory: `/deploy/node/discovery` **or**
  `/deploy/node/classic`; Compose Location for either:
  `/docker-compose.yaml` **when using Raw (deploy file as-is)** under
  Advanced → Docker compose. The managed parser adds an incompatible
  `networks` entry to the bootstrap `network_mode: none` and Agent
  `network_mode: host`; using `docker-compose.coolify.yaml` in Raw mode
  causes a circular `extends` because Coolify renames it to
  `docker-compose.yaml` at runtime. Use the self-contained generic file.
  The tracked `/docker-compose.coolify.yaml` adapter still exists as a
  managed-parser source, but it is **not** the accepted tambov entrypoint.
  The service directory
  `/services/node` is **not** the Coolify Base Directory.
- Compose project, volumes and credentials are unique to the selected
  installation. For multiple Nodes on one host assign distinct Compose
  project names in the orchestrator; never share the private volumes.
- One public HTTPS `CONTROL_PANEL_URL` for enrollment and outbound
  Protobuf-binary WSS `/api/node-control/control/ws`. The Node has **no**
  management domain, published host port or rootful host Docker socket.
- Persistent named volumes: `agent-state`, `rootless-data`,
  `rootless-run`; **never delete them during redeploy**. Host
  `/etc/hostname` is read-only and supplies the Node name.

## Deployment updates

The stable Agent and Node must **not** restart on arbitrary source pushes.
Keep both Classic and Discovery Node resources on **manual deployment only**
until isolated runtime acceptance, and always inspect the intended commit
before deploying. `Watch Paths` are not a required part of this manual
deployment contract; parser metadata in Compose does not enable webhooks.

If the operator later explicitly enables GitHub App automatic deployments,
scope a given Node installer to its own `deploy/node/<mode>/*.yaml` and
`services/agent/**`, excluding documentation-only changes as appropriate.
Do not automatically replace the Agent for an independently updatable Node
release; its pinned digest is managed through the private Unix API.

## Discovery — preferred first isolated DEV Node

The Node self-registers using an invitation issued in the panel under
**Nodes → Discovery**. It may remain pending until the operator approves
it. Do not precreate a Classic identity.

| Coolify field | Value |
| --- | --- |
| Git repository | `KobaProduction/WayLane` |
| Branch | `main` after locally validated direct push; pin the tested commit for a pilot |
| Base Directory | `/deploy/node/discovery` |
| Compose Location | `/docker-compose.yaml` (Raw mode) |
| Build Pack | Docker Compose |

Set `CONTROL_PANEL_URL` to the trusted public HTTPS Panel origin and
`DISCOVERY_TOKEN` to a protected `wl_disc_...` invitation for initial enrollment.
After enrollment and a confirmed authenticated connection, remove the invitation
binding from the application and revoke the invitation when no other installation
needs it. Preserve `agent-state` on redeploy. A missing or unregistered identity
requires a fresh valid invitation. Node rejects invalid stored credentials.
`NODE_TOKEN` is always empty. HTTPS/WSS is mandatory. The
node learns its own name from Linux `/etc/hostname`, and communicates
over one outbound binary-Protobuf WSS connection. The panel must approve
the Node before it receives core-management commands.

## Classic — pre-registered Node

The panel administrator creates the Classic Node and receives its one-time
`wl_node_...` credential, which is stored as protected `NODE_TOKEN`.
The Node receives its host name from Linux `/etc/hostname` on first
authenticated telemetry.

| Coolify field | Value |
| --- | --- |
| Git repository | `KobaProduction/WayLane` |
| Branch | `main` after locally validated direct push; pin the tested commit for a pilot |
| Base Directory | `/deploy/node/classic` |
| Compose Location | `/docker-compose.yaml` (Raw mode) |
| Build Pack | Docker Compose |

Set `CONTROL_PANEL_URL` to the trusted public HTTPS Panel origin and
`NODE_TOKEN` to the protected one-time credential.
`DISCOVERY_TOKEN` is always empty. HTTPS/WSS is mandatory.
No extra DNS listener, gRPC target or published Node management port is
needed. Both profiles build the same Node runtime.

### Server user namespace policy

On `tambov`, Linux has `kernel.apparmor_restrict_unprivileged_userns=1`
and `kernel.apparmor_restrict_unprivileged_unconfined=1`. With
`apparmor=unconfined`, RootlessKit cannot create its child namespace;
under `docker-default`, namespace creation succeeds but the kernel
transitions to the restricted `unprivileged_userns` profile and denies
`CAP_SYS_ADMIN` needed for a private namespace mount. The host already
provides an installed `rootlesskit` AppArmor profile with an explicit
`userns,` rule. An ephemeral non-root container using that profile
passed `unshare -Ur -m` and `mount --make-rprivate /` inside the isolated
mount namespace. The Agent therefore requires `apparmor=rootlesskit`
and `seccomp=unconfined`. Additionally, Docker masks `/proc` paths in
outer containers by default; nested rootless runc then fails to mount
its own procfs (even for a minimal `docker run`). Set
`systempaths=unconfined` on **only the non-root Agent**. This broadens
access to previously masked kernel paths within that container, so it
must remain UID/GID 1000, read-only rootfs, with dropped capabilities
except SETUID/SETGID and a private Docker socket. On tambov, the exact
configuration (with the existing `/dev/net/tun` device) passed an
isolated rootless Docker nested-container test, and rebuilt the Node
seed including the `RUN` instruction. Do not disable global AppArmor
userns controls or mount a rootful host Docker socket.

Verify the installed `rootlesskit` profile and the full nested runtime on
each host. These tests do not by themselves confirm enrollment, WSS,
Xray execution or externally reachable TCP/UDP VPN traffic.

## Host network and dynamic ports

The outer Agent uses `network_mode: host`. Its embedded Docker Engine
29.5+ runs through the vendor `dockerd-entrypoint.sh` with native
RootlessKit `--detach-netns`, while keeping `slirp4netns` for the private
daemon network. The Node and VPN Cores use `--network host` in the private
Docker daemon, **joining the physical Linux host network namespace**. No
RootlessKit port-forward API, static Compose `ports:` mapping or per-Core
Agent port rule is needed. VPN TCP/UDP listeners change dynamically without
reinstalling Agent; the physical router's WAN forwarding is independent.
Do not use RootlessKit `--net=host`: this conflicts with Moby 29.5's
RootlessKit version reporting. Keep Docker's private build networking;
run Node and VPN Cores with `--network host` as the existing launcher does.
The host firewall/cloud security rules, IPv6, privileged ports (<1024),
Docker Desktop host settings and TUN/UDP remain independent acceptance gates.

## Tambov host-network acceptance — 2026-11-17

On the existing WayLane DEV Node, the installed Agent image at Git commit
`a772939` uses the vendor `dockerd-entrypoint.sh` with RootlessKit
`--detach-netns`. The daemon retains its private `slirp4netns` network for
Docker internals; the Node and Xray child containers use `--network host`
and share the **physical Tambov Linux host network**. This is not the
unsupported RootlessKit `--net=host` mode.

Confirmed on the live machine **after a Coolify Agent restart**:

- `WayLane / Node` is `running:healthy` with zero recorded container
  restarts in the inspected state; private rootless Docker is available
  and its Node and Xray child containers are both running with host network
- `rootlesskit` argv contains `--detach-netns`; the RootlessKit port API
  `/v1/ports` returned `null`, i.e. no active port-forward rule
- host `ss` shows the Xray process directly listening on TCP `62051`
- a historical independent remote TCP probe reached the Tambov WAN TCP
  `62051` after Agent restart; this external probe is no longer part of the test setup
- WayLane Backend reported the existing Node connected and Xray desired
  generation `11/11` with `runtime_status=running`, no Xray error
- a real subscription fetch returned HTTP 200 with VLESS/REALITY TCP
  pointing to `62051` (Google SNI), unchanged by the Agent restart

For this historical Koba pilot, the operator restricted tests to **Tambov → Tambov**.
Other deployment pilots have distinct infrastructure owners and scopes; they
are not part of this KobaProduction acceptance. A same-host handshake validates
Xray locally but does not independently prove WAN reachability.

The **OpenWrt WAN → Tambov LAN** forward for TCP `62051` is still needed
because Tambov itself has a private LAN address. RootlessKit no longer
requires any additional forwarding; Agent restart restores the listener
without re-registering a port. The previous hand-added RootlessKit rule
is not part of this accepted design. A full REALITY handshake from an
independent WAN client, UDP and TUN traffic, and whole-host reboot
recovery remain unverified; an accepted TCP handshake is not proof of
all VPN transports.

## Supported Core runtimes

The Node manages Xray and BlazeCore; enrollment starts neither Core. The
classic and discovery installations keep the same two outer services:
bootstrap and the stable Agent. Neither Compose variant installs a standalone
WireGuard or AmneziaWG engine. WireGuard/AmneziaWG settings supported natively
by Xray or BlazeCore remain part of that engine's own configuration.

Update the Panel before rolling out a Node without the retired standalone
driver, so old desired operations are not replayed. If a node was previously
configured with a standalone profile, account for the existing runtime before
upgrading it. Removal of support does not stop or delete existing children,
remove saved data, or reinterpret a profile as another Core. Any transition
of an existing node requires a separate operator-approved rollout.

## Isolated development pilot — 2026-11-12

On KOBA-LAPTOP (Docker Desktop / Ubuntu WSL2), an isolated Compose project
built from `main` at `0b3f7a1` was exercised with a synthetic local
Discovery target, **not** the public WayLane panel. Observed acceptance:

- One-shot bootstrap exited 0; stable non-root Agent started embedded rootless
  Docker 29.5.3, with private persistent volumes and no public management port
- Agent rebuilt its local Node seed from the bundled binary after source
  update; the Node container's immutable image ID matched the seed image ID
- Inner Node ran in the private user namespace, mapped its UID 0 to outer
  non-root UID 1000, and created `identity.json` with mode 0600
- Node reached `POST /api/node-control/enroll` at the intentionally absent
  local test endpoint, which returned connection refused; no real credentials
  or live WayLane enrollment were attempted

The synthetic pilot has since been **fully removed from KOBA-LAPTOP** at the
operator's request: all WayLane pilot containers, images, named volumes and
its temporary repository clone were removed. No laptop Node is installed.
That *former laptop pilot* did not authenticate to the panel or test VPN
traffic. The live tambov server acceptance is documented separately below.

## Current tambov development resource — 2026-11-12

Coolify `WayLane / development` has the independent **WayLane / Node**
resource (`o3tsn2bdcpxyhtqshpzfosfw`), sourced from
`KobaProduction/WayLane` `main` on `tambov`, destination
`WayLane Development`, base `/deploy/node/discovery`,
`/docker-compose.yaml` with **Raw (deploy file as-is)** selected, on
accepted commit `f56475f`. Deployment is **manual only**, without a
separate public Node management domain or published host ports.

Observed on the real server (not just source tests):

- One-shot bootstrap exited **0**; the persistent Agent is **healthy**
  and remains UID/GID 1000 with private rootless Docker
- The nested `waylane-node-runtime` is **running**, with zero recorded
  container restarts at the initial inspection, seeded from the approved
  Agent image; the three dedicated named volumes are preserved
- A real panel-issued Discovery invitation (ID 1, 24-hour lifetime,
  auto-approve) enrolled one Node. PostgreSQL registration status is
  **approved**, and its `machine_metrics` and `last_seen_at` are updated
  over the authenticated binary-Protobuf WSS control channel
- The invitation was **revoked** after enrollment, preventing further
  registrations with that token. `DISCOVERY_TOKEN` remains stored in
  Coolify as a protected **runtime-only** setting, never a build argument;
  the already-enrolled Node reconnects with its own persistent identity
- A controlled outer Agent restart completed successfully: Agent returned
  **healthy**, the same nested Node container resumed, and the next
  PostgreSQL inspection showed `approved`, non-null `machine_metrics`,
  and a heartbeat only **12 seconds** old after restart

The Node's machine metrics are persisted by the WayLane Backend via WSS,
**not** sent directly to SigNoz as OTLP. Backend's own OTLP exporter is a
separate observability channel. Node enrollment, remote control transport
and telemetry passed acceptance on 2026-11-12. A first non-public Xray
Core action and TCP proxy egress passed on 2026-11-13 (see below).
**Public VPN access and end-user client traffic are not accepted.**
That historical pilot covered Xray only.

## Minimal Xray TCP example — 2026-11-13

An **explicitly manually applied** Xray desired-state example is tracked in
[examples/xray-loopback-socks5.json](examples/xray-loopback-socks5.json).
It has exactly one SOCKS5 inbound bound to `127.0.0.1:18443`, UDP disabled,
and a direct outbound. **It has no authentication, so it must never be
bound to a public or LAN address.** Nothing in the example deploys
automatically or changes the Node's managed authentication.

The tambov Node applied this JSON as Xray `26.10.21` desired generation
`1`. PostgreSQL reported `applied_generation=1`,
`runtime_status=running` and no error. The Agent-owned private rootless
Docker showed `waylane-xray` running. A disposable curl container on the
**same private rootless network** made an HTTPS request through SOCKS5 and
received HTTP `200` from `https://example.com/`. Host `ss` showed no
TCP listener on port 18443 and the Xray container has no host port
bindings. Thus, the demo exercises the WSS → Node → Core → outbound TCP
path without opening a remotely accessible proxy or VPN.

This is not production client acceptance: real VLESS/TLS/Reality inbound,
subscription provisioning, public TCP/UDP routing, firewall policies,
traffic accounting and a client tunnel have **not** been tested. Remove or
replace this loopback demonstration through the authenticated Xray desired
state API before a public rollout.

## Runtime secrets and acceptance

The only operator values are `CONTROL_PANEL_URL` (required HTTPS origin)
and **exactly one** mode-specific secret for initial installation:
`DISCOVERY_TOKEN` (Discovery) or `NODE_TOKEN` (Classic).
Never commit or expose the token to the image build. Coolify should store
it as a protected, runtime-only secret; no placeholders with live values.
All configured Panel origins must use verified HTTPS; DEV/PROD feature flags are not part of the installer.

For this Node profile, verify Coolify's **Raw effective Compose** (not the
managed parser): two services, successful one-shot bootstrap (0), non-root
Agent UID/GID 1000, private volumes, read-only host hostname mount, no
published management ports and protected runtime-only credentials. Server
`tambov` has passed nested rootless Docker startup, HTTPS enrollment,
authorized WSS/Protobuf heartbeats and retained identity after restart.
A non-public loopback-only Xray Core action and outbound SOCKS5
TCP request have been accepted on the live Node (see example above).
Public TCP/UDP reachability and external VPN-client traffic remain
**unaccepted**.

Roll back by selecting the previous approved Git revision **without
destroying volumes**, checking bootstrap/agent and restored WSS control.
A source rollback cannot reverse changed persistent registration data;
back up the identity volumes before a planned migration. The pilot must not modify unrelated services, credentials, or client routing.
See [Node architecture](../../services/node/README.md) and
[wire protocol](../../shared/contracts/NODE_CONTROL.md).


### Built-in read-only Xray StatsService reporting

Every Node reads private StatsService counters over its existing runtime and
reports them on authenticated binary WSS. There is no separate ENV switch.
Xray configuration materialization enables stats and per-level user counters
while preserving unrelated policy. Verify the Backend migration
`c41a5e8dbe23` and compatible Node version; already-running Xray with old
policy may require an explicit Core restart rather than a silent one.
Counter observations are bounded and non-resetting. They do not authorize
commercial billing. Existing Nodes and Agent deployments remain manual-only.


### Abnormal Agent exit and persistent runtime sockets

`agent-state` and `rootless-run` are separate Coolify-scoped volumes and are
preserved across Agent restart. If the outer container dies during embedded
Rootless Docker startup, abandoned `containerd.pid`/private socket files in
`rootless-run` or a dead `agent-state/control/agent.sock` can prevent further
starts. The stable Agent reclaims **only** known-owned, demonstrably dead
runtime endpoints before starting its Docker daemon and local Unix API. It
fails closed if a socket remains active, the owner/type differs, or health
is ambiguous. Do **not** delete `rootless-data`, Node identities, Core state,
volume collections or unrelated Docker sockets while diagnosing this.
First check Docker `restartCount`, the actual error in Agent logs and the
private Rootless Docker health. Running status is not equivalent to a healthy
Node/Xray; validate the existing private SOCKS5 traffic separately.

### Discovery invitations and shared Node image access

Discovery invitations are managed in `/nodes/tokens`. An operator can create,
rename, expire, disable, re-enable or rotate a token. The database stores
SHA-256 hashes, not plaintext. Only creation and rotation return the new
token once. Revocation or rotation does not change installed Node identities,
Agents or Core configuration.

Configure the optional shared GHCR key in `/nodes/registries`. Use a dedicated
GitHub username and a classic PAT with read:packages for the official
`kobaproduction/waylane-node` and `kobaproduction/blazecore` packages.
Use **Check access** to test package visibility without starting a deployment.
The first Node still comes from the bundled seed. Enrollment, the outer Agent
bootstrap, public Xray pulls and CI publication remain independent.

Backend stores the write-only PAT in the encrypted
`node_shared_registry_credentials` table (Alembic `c4bd1a9fa212`). The Panel
exchanges it at GHCR for a repository-specific pull grant. Only this grant
crosses the authenticated binary WSS. Node uses it for the official BlazeCore
image, or forwards the Node image grant to Agent over the private Unix socket.
The owner supplies the grant directly to the private Docker Engine for a
digest-pinned pull. Keep the PAT out of Compose, environment variables and
per-Node settings. Previously stored overrides for the official Node package
are ignored.

Private pulls require Node capability `ghcr.pull.v1` for BlazeCore and
`node.ghcr-pull.v1` for Node updates through a compatible Agent. Older
installations need updated images before they can use the new protocol.
Package access alone does not establish signed image provenance or a
successful runtime installation. Test those separately on a designated Node.

BlazeCore stable and prerelease versions are selectable in the same OCI
catalog. Stable releases use the promoted version tag and the stable workflow
attestation. Prereleases use the exact build tag published for the GitHub
release commit. Both paths check the Linux amd64 manifest and revision,
then pin the resolved image digest for installation. A missing preview
image never falls back to the moving master tag.

### Existing private Node image registry compatibility

The Node detail card does not configure registries or update the Node service
or Agent. Per-Node registry settings cannot be created, edited, selected as a
default or deleted through the operator API. Existing approved custom image
repositories and their encrypted pull credentials are retained for previously
configured Nodes. They are scoped to that Node and are not shared by the Core
catalogs. The canonical `ghcr.io/kobaproduction/waylane-node` remains the built-in
Node image source. No global mirror variable or manual Coolify environment
override is required.

The Node Registry stores each Node's repository, **preferred default source**,
and optional username/password in its existing Backend PostgreSQL; passwords
are encrypted at rest with the
already-installed `WAYLANE_TLS_SECRET_KEY` Fernet vault and **never returned
by read endpoints**. The panel shows repository, username and only a boolean
credential-present indicator. Configured credentials are not copied to the
Backend release-operation journal or publicly exposed as Node metadata. A
Node's registered registry does not authorize any other Node.

For a legacy custom repository update, Backend checks
that the selected image repository belongs to that Node and sends its decrypted
credentials **only in the authenticated binary WSS command** to the correct
Node. Node forwards that one operation via the private mode-0600 Unix Agent
API. Agent uses a temporary private Docker CLI configuration in its **tmpfs**
to authenticate/pull the exact digest and deletes it before any operation
completes. Neither Agent's persisted release journal nor the durable Node
identity contains registry passwords. Agent only records the non-secret names
of approved repositories previously used on that installation in its private
0600 state so that a restart or rollback can still recognize the installed
image. These are separately authorized infrastructure release choices, not
controls or credentials for Core installation.

All release targets must be immutable `<full-repository>@sha256:<64 lowercase
hex>` references; no `latest`, arbitrary image, URL scheme or host-only
registry is accepted. Database image fields are bounded to 128 characters;
repository paths are limited to 55 characters. Digests can **differ** across
registries; always use the digest reported by the selected registry's own
build/publish action.

The official GitHub Actions workflow publishes each validated Node `main`
source update as a new `node-vMAJOR.MINOR` release to GHCR (major set in
`services/node/VERSION_MAJOR`, minor incremented by CI); its immutable Git
tag is written after successful OCI/receipt verification. Historic dated
`node-v*` tags remain intact. Publication to a custom registry is owned by
its separate setup; there is deliberately **no** global `publish-secondary` job and no GitHub
Registry credentials in these WayLane runtime manifests. A configured private
registry requires a valid read-only identity for that specific Node; the
Panel stores that identity, not GitHub App or host Docker credentials. Docker
must trust the registry's TLS certificate. Registry creation, authenticated
pull acceptance, a real Node version cutover and WSS/Xray/rollback traffic
checks are **not** implied by source-level validation.

The new Backend Alembic revision `b92c56e21a05` adds per-Node Registry
records without deleting prior registration/operation state. Do not apply
this migration or manually redeploy the stable Agent without the separate
operator-approved DEV acceptance sequence.

### Legacy one-time seed recovery (DEV operator)

A Node installed before repository-scoped GHCR pull grants may be unable to
update itself even when the shared GHCR PAT in the Panel is valid. Do **not**
send the PAT to the legacy Node, make the official package public, register a
replacement Node or delete the Agent's persisted volumes. The stable Agent
has a narrowly scoped recovery option in the private Unix API; see
[Agent recovery](../../services/agent/README.md#one-time-private-recovery-from-an-obsolete-node).
It restores the current Git-built embedded seed with an exact prior-image
precondition and a WSS-confirmed rollback window. Only one manual Agent
compatibility redeploy is needed to introduce this private recovery feature;
ordinary future releases still use Panel → Node → Agent, pinned OCI digests
and transient repository-scoped grants.

The exceptional seed → official immutable image transition uses
[`check-dev-seed-handoff.py`](scripts/check-dev-seed-handoff.py) and the
separate verified GitHub Actions artifact SHA, bound to the exact old Agent
journal and live Panel enrollment. Ordinary Node updates keep the stricter
pinned-image preflight and never rebuild the outer Agent.

### Independent Node versions and long-lived Agent

The outer Compose Agent is deliberately stable; upgrade it only with a
separately approved manual Coolify deployment. A healthy Node seed image is
**not** implicitly replaced by an Agent rebuild. Node releases are immutable
OCI images approved by digest for the individual Node. A successful Node source
push to `main` publishes the next official `node-vMAJOR.MINOR` GHCR image;
additional Registries have separate publication workflows. Updates flow
Panel → authenticated binary WSS → current Node → private Agent Unix API →
bounded replacement/rollback of the inner Node only.
This preserves all installation-scoped volumes and unaffected Core containers.
Do not configure automatic Coolify Node/Agent deployment or turn a Node image
release into an outer Agent rollout. Startup and error states are distinguished
from verified WSS control and actual SOCKS5 consumer behavior.


### Reboot recovery for stable Agent; bounded inner Node/Core retries

Classic and Discovery deploy the **outer Agent** with
`restart: unless-stopped`. This restores it after a host/Docker daemon
restart, including when the previous host migration or shutdown sent
SIGTERM and the Agent exited with status 0. Docker's `on-failure:3`
policy **does not** start a container on daemon restart and was the cause
of the November 19/20 downtime after the host move. A deliberate
`docker stop` (including an explicit stop in Coolify) must remain stopped;
an operator must start the existing Agent again.

Docker has no combined `unless-stopped` + maximum-retry setting. The
outer Agent may therefore enter a repeated-failure restart cycle if its
private rootless startup is permanently broken. Docker backs off repeat
restarts; operators must inspect `restarting`/health and the Agent logs,
not infer VPN readiness. **Inner Node and Core containers retain bounded
`on-failure:3`** so an invalid Node/Core release does not repeatedly
restart all day. Keep the existing Agent healthcheck, private Rootless Docker
ownership, immutable Node release flow, and manual-only Coolify deployments.
Do not add a second systemd supervisor or another public control endpoint.

For an existing healthy Agent, change the container's Docker restart
policy **in place** to `unless-stopped` to avoid an unnecessary Xray/WSS
interruption. Verify the effective Docker policy after the change; a Git
source commit alone will not modify a manually deployed Coolify container.
A later authorized manual Compose deployment must use the updated tracked
file to preserve the new policy. Never use `docker compose down -v` or
delete `agent-state`, `rootless-data`, or `rootless-run`.

Recovery after any actual host reboot requires separate acceptance:
Agent healthy, private Rootless Docker initialized, inner Node running
with a fresh authenticated Backend WSS, Xray desired/applied matching,
correct *current* listen port, and a real existing client traffic path.
Do not claim this reboot acceptance from a policy update or build alone.

Operator-managed Node release operations have bounded 10-minute Backend
resolution, even if an Agent cannot be contacted. An update's first 85% is
Docker image pulling and replacement only; both success and rollback demand
a **new authenticated Node WSS**. A stopped Node cannot receive a fresh WSS
reconnect command; use the existing authorized Coolify Agent recovery workflow
instead of introducing a public Agent management listener.

The Node digest published by the `node-v*` workflow must be pullable from
inside Agent's private Rootless Docker registry context. If private access
is required, the Agent uses the configured package-read credential for that
operation and an ephemeral tmpfs Docker configuration.
If the chosen Registry remains inaccessible, the update fails in `pulling`
with `image_unavailable` **before** the existing Node is stopped.
Publishing a tag or building an image does not automatically deploy that image
or change the Agent's Compose resource. Check package accessibility and select
the immutable digest explicitly before starting an update.

For a scoped, offline evidence check before updating the independently
replaceable DEV Node, see [DEV Node release preflight](dev-node-release-preflight.md).
