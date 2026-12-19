# WayLane monorepo — service owners

KobaProduction/WayLane main is the authoritative source layout following
monorepo merge. All active source, CI, release and Coolify build contexts must use this single monorepo.
The former frontend and node repositories have been removed. No separate
repository is authoritative for backend/frontend/node builds or deployments.

Read ArthurKoba/ai-agent-workflow/AGENTS.md and the skill for the task.
For Koba infrastructure operations, read ArthurKoba/infrastructure/AGENTS.md and the affected current-state documents. The WayLane panel belongs to KobaProduction, not to an external commercial VPN deployment.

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
  Do not bypass it. A passing pre-commit hook is not full verification: run the
  affected services' native checks and the root pre-push check before
  integrating a branch. CI requires the native builds and tests. When backend
  behavior or transactions change, verify the required local SQLite and
  disposable PostgreSQL suites; never test against a deployed database.

## Git delivery — validated direct push to main

For this repository, the operator selected **local validation followed by a
direct push to `main`**, without opening or extending pull requests by default.
Use the current authorized checkout, verify the affected service owners with
their native tests/build checks plus the root pre-push gate, and publish ordinary
fast-forward commits directly to `origin/main`. Do not force-push, bypass
hooks, or rewrite history. Confirm remote `main` still matches the tested
base before sending commits.

This direct workflow applies only while GitHub and the active transport allow
writing to `main`. If branch protection, mandatory review or tool restrictions
prevent it, stop and report the restriction; do not bypass it by switching
credentials or transport. The operator authorizes GitHub App push-triggered Backend/Frontend DEV
deployments under this auto-deploy policy. Pushing does **not** authorize
manual Dependency/Node redeployments, independent production migrations,
Node enrollment or traffic cutover.

If the operator explicitly wants the Node/Agent Linux checks to run on
GitHub rather than using WSL, set `WAYLANE_LINUX_MAIN_CI=1` for one ordinary
native Windows push. The hook accepts only a single fast-forward update of
the existing `main` on canonical WayLane `origin`, with real matching Go
changes and unchanged workflow and runtime verification files. It still runs
local Backend, Frontend and layout checks. The unchanged GitHub Node workflow
runs stock Node and Agent Linux checks for that exact main push. Configured
DEV autodeploy may start before CI concludes; report any failed or pending
check rather than calling the release green. This mode does not apply to
tags, other refs, non-fast-forward updates or manual deployment. Without the
explicit flag, the regular pre-push checks are unchanged.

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
