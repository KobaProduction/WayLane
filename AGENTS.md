# WayLane monorepo — service owners

KobaProduction/WayLane main is the authoritative source layout following
monorepo merge. All active source, CI, release and Coolify build contexts must use this single monorepo.
The former frontend and node repositories have been removed. No separate
repository is authoritative for backend/frontend/node builds or deployments.

Read ArthurKoba/ai-agent-workflow/AGENTS.md and the skill for the task.
For Koba infrastructure operations, read ArthurKoba/infrastructure/AGENTS.md and the affected current-state documents. The WayLane panel belongs to KobaProduction, not to an external commercial VPN deployment.

## Required Serena workflow

Use Serena for every WayLane development task. Before inspecting or
changing code, activate Serena for the exact checkout being edited and
verify the project root. Use its symbol, reference, search and editing
tools throughout the task. Local development uses local Serena against
the current working tree. A separate server checkout cannot substitute
for it. Shell commands may supplement Serena for builds, tests and Git.
If Serena is unavailable, restore it before continuing development or
report the blocker and stop.

Use the project MCP connection `serena_waylane` in `.codex/config.toml`.
Share one local server per checkout with separate MCP client sessions.
Verify the active root and both TypeScript and Python language servers
before working. If the endpoint is offline, ensure the local Serena
project lists `typescript` and `python` under `language_servers`, then
start the shared server from the repository root in a dedicated terminal.

```powershell
serena start-mcp-server --project . --language-backend LSP --agent-interface tools --transport streamable-http --host 127.0.0.1 --port 8774 --enable-web-dashboard false --enable-gui-log-window false --open-web-dashboard false
```

Reuse the running endpoint for subsequent operations. Do not start a
new Serena server for each request or switch another client's project.

## Ownership

- services/backend/: FastAPI API, durable data, subscriptions, scheduler,
  node orchestration, telemetry relay/export.
- services/frontend/: separately built React/Vite UI and browser diagnostics.
  No database credentials or SigNoz bearer may enter this bundle.
- services/agent/: stable installed supervisor and rootless Docker owner;
  manages replaceable Node image via private versioned Unix control API.
- services/node/: independently updatable Go Node image; owns one outbound
  WSS/Protobuf connection and manages VPN Cores using Agent-owned private Docker.
- deploy/node/{classic,discovery}/: separate Git-backed deployment owners,
  each with `docker-compose.yaml` and `docker-compose.coolify.yaml`; shared operator README at `deploy/node/README.md`.
  See `deploy/node/README.md` for Watch Paths, secrets and test boundaries.
- services/external/: approved contracts for separate PostgreSQL,
  API load balancer/ingress, external SigNoz OTLP endpoints.
- shared/contracts/: narrowly scoped protocol DTOs, no ORM imports.

Each internal service owns its Dockerfile, dependencies, tests and deployment.
CI must validate affected owners independently. The active DEV Coolify
Backend and Frontend resources use GitHub App push-triggered automatic
deployment from `main`, filtered by **saved, repository-relative** Watch
Paths `services/backend/**` and `services/frontend/**`, respectively.
Dependencies (PostgreSQL) and Node/Agent remain manual-only. Never leave
these application filters empty or turn on automatic dependency/Agent
deployment. Before moving Docker build inputs or deployment manifests,
update the saved Coolify Watch Paths and the canonical matrix in
[deploy/README.md](deploy/README.md); verify both values on the live
resources before publishing changes that depend on them.
Preserve all original upstream licenses and service history.
No production DNS, data, token or routing changes before authorized cutover.

## Subscription Access contract routing

For any change to public subscription URLs, client-format detection, denial
presentation, commercial admission, HWID, browser subscription pages or device
webhooks, first read [Subscription Access](docs/contracts/subscription-access.md)
**in full**. It owns the product intent, request-stage invariants, client
response matrix and SA-01–SA-12 acceptance checklist. Check relevant scenarios
against implementation and tests, update the evidence in the same change and
do not call pending hardware/client acceptance complete. Backend OpenAPI owns
the HTTP schema; this product contract is not a second API definition.

## Architecture and verification

- Backend code follows the inward-only context boundaries documented in
  [Backend architecture](services/backend/ARCHITECTURE.md). Domain and use
  cases cannot depend on FastAPI, SQL, transports or runtime services.
- Maintained backend application functions have cognitive complexity at most
  15 and at most 20 physical lines of code in their bodies. Do not satisfy a
  metric with compressed formatting, artificial wrapper chains, suppressions
  or a new baseline. Extract cohesive policy, use cases or adapters instead.
- Frontend source follows strict Feature-Sliced Design and the configured
  frontend architecture and quality checks. Use public slice entry points.
- The repository's staged pre-commit hook runs the configured lint commands.
  Do not bypass it. Pre-commit is not full verification: follow the Git
  delivery policy below for local units and stock GitHub checks. Backend
  SQLite/API and PostgreSQL integration use only disposable fixtures in CI;
  never test against a deployed database.

## Git delivery — validated direct push to main

For this repository, the operator selected **local validation followed by a
direct push to `main`**, without opening or extending pull requests by default.
Use the current authorized checkout and ordinary fast-forward pushes to
`origin/main`. Pre-commit still runs staged project lint. For existing canonical
`main`, pre-push checks the exact outgoing tree and runs layout and complete
portable unit suites for affected Backend and Frontend owners. GitHub Actions
runs the unchanged full service gates on that same pushed commit: build,
integration and platform-dependent checks, including Linux Node and Agent.
When the hook cannot prove unchanged matching CI, it keeps the stock local
checks. Other refs and releases retain their original checks.

Do not force-push, bypass hooks, or rewrite history. Confirm remote `main`
still matches the tested base before pushing. If protection or permissions
forbid a direct push, stop instead of changing the transport. The configured
Backend/Frontend DEV autodeploy may begin before CI concludes. Do not call
the release green before GitHub Actions finishes. Do not manually redeploy
Node, Agent, dependencies or production without separate authorization.

## Thin Node and Agent contract

WayLane Panel is the sole owner of product policy and desired state. Read
[Node Control](shared/contracts/NODE_CONTROL.md) before changing this boundary.

- Backend resolves subscriptions, quotas, device eligibility, addresses,
  delegated networks, routes, presets, compatibility and release selection.
  It sends complete, validated operations over the existing WSS contract.
- Node is the local executor. It translates commands into the installed
  Core's private API, runs native preflight, enforces local resource ownership,
  revision and lease fences, reconciles effects and reports actual state.
  Keep product rules and copies of the editor schema out of Node.
- Agent owns the private rootless engine, Node installation, updates,
  supervision and recovery. Keep Core adapters and Panel policy out of Agent.
- Prefer Panel-only changes whenever deployed capabilities suffice.
  New optional Core response fields must not require a rollout. Add a
  capability only for a new execution requirement and explain why the current
  executor cannot perform it. Node releases and Agent upgrades are separate
  maintenance operations. Never couple them to ordinary Panel or Core updates.
- Test policy at the Panel, test execution and rollback at the relevant
  executor, and cover additive responses alongside invalid or stale receipts.

## Agent -> Node -> Core architecture

The installation has exactly two outer Compose services: one-shot privileged
bootstrap and a stable non-root Agent. Agent owns private rootless Docker
Engine 29.5+ and independently versioned Node lifecycle/recovery.
Node is a separate inner container with the only outbound binary WSS to Panel,
and manages Xray and BlazeCore VPN Cores as siblings. Native protocols inside
those engines are not separate Node Cores.
There is no additional host daemon or host Docker socket.
Agent's private Unix API v1 updates Node without reinstalling Agent.

The outer Agent uses Linux host networking, and Node/Cores use host networking
inside rootless Docker 29.5+. No static Compose port mappings: each Core
controls its own unprivileged TCP/UDP listeners dynamically. Privileged ports
below 1024, cloud firewalls, Docker Desktop network modes, TUN, UDP traffic
and restart acceptance remain distinct operational gates. Source CI is not
runtime acceptance.
