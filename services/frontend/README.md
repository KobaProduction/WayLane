# WayLane Frontend

Repository owner: **Koba Production**; source is `KobaProduction/WayLane/services/frontend/` in the sole WayLane monorepo. This directory contains the admin dashboard and future subscriber landing page.

Current source: the upstream React/TypeScript dashboard (transitional).
Target: Vue 3 with separate admin and subscription-page routes. Do not claim
Vue has been implemented yet.

### Initial build
- Install compatible Bun/Node toolchain.
- Run `bun install --frozen-lockfile` and `VITE_BASE_API=/ bun run build`.
- Build frontend from `services/frontend/` inside the single `KobaProduction/WayLane` repository. No additional source checkout is required.
- This directory builds its own `frontend` image inside the same monorepo; the backend image is built independently from `services/backend/`.
- Coolify DEV deploys **Backend**, **Frontend**, **Dependencies** (PostgreSQL) and
  **Node** as four independently owned Compose resources in the `WayLane`
  project. Backend/Frontend builds use `main` from the same monorepo and
  the organizational Coolify Git Source `KobaProduction GitHub` (not the
  personal-account `koba-coolify-github-deploy`).
  The saved Frontend Watch Path is `services/frontend/**`, and Backend uses
  `services/backend/**`; a frontend-only commit must not redeploy Backend.
  Dependencies and Node/Agent are manual-only. Check and preserve the live
  filters using the [deployment owner matrix](../../deploy/README.md).
- Saved Xray Core Editor profiles can be explicitly applied to autonomous
  Nodes through UUID-first Node Registry and authenticated WSS. TLS bindings,
  Node lifecycle events and commercial subscription admission use the same
  control plane; the old numeric PasarGuard Node API and React consumers are
  retired in Issue #21.
- `/nodes` renders Classic/Discovery registration, Core assignment, per-Node
  Xray/AWG desired state and read-only cumulative traffic diagnostics.
  `/nodes/tokens` is the dedicated operator tab for hashed Discovery
  invitations (including expiration/auto-approval/rotation) and the shared
  write-only GHCR PAT. The built-in GHCR token is stored encrypted by the
  Backend and applies to all Nodes selecting the official image repository,
  while custom Registry credentials remain Node-specific. No plaintext PAT
  is ever returned to the frontend after the initial save.
  `/nodes/logs` displays sanitized WSS control events rather than raw old RPC
  streaming logs. The statistics page separates historical numeric Node
  records from autonomous UUID-first counters and heartbeats. Individual
  outbound RTT remains unverified: Core Editor displays assignment/runtime
  state instead of misrepresenting it as a network latency measurement.

**Subscription Access contract:** [cross-service requirements and acceptance
matrix](../../docs/contracts/subscription-access.md) own browser visibility,
client format selection and denial messages. New frontend behavior must agree
with Backend's public subscription routes and this contract, rather than
inventing separate UI-only semantics.

The existing subscription-page HTML lives in backend until Vue replacement is
built, to avoid breaking client links. WayLane subscriptions belong to this
KobaProduction panel; a separately configured external Core authorization
receiver is optional. For attribution and legal terms see UPSTREAM.md and LICENSE.


### BlazeCore saved configuration catalog (incremental #29)

`/nodes/cores?engine=blazecore` is the first engine-specific view in
the existing VPN configuration catalog. Authorized operators can save a
currently applied native BlazeCore profile as a separate encrypted document.
A Node's BlazeCore panel can then select a saved document and explicitly
queue application through the Backend's versioned Node preflight pipeline.
This does not reveal saved credentials in the list or automatically deploy
when a document is saved. Operators can also create a new empty BlazeCore document and edit local
Mixed/SOCKS inbound listeners in a dedicated form for name, kind, port and
write-only credentials. The editor only updates the saved document revision,
not the assigned Node. The shared adapter-driven Core Editor now stages typed
XHTTP/REALITY, WireGuard/AmneziaWG, protected preset bindings, Anti-DPI,
listener-local DNS, client-group policies including URL-test, and bounded
native routing rules in the same revision-fenced Draft/Preview/Save flow.
Existing DNS endpoints, probe URLs, private keys and rule matches remain
write-only; unknown imported native structures are preserved or visibly
read-only, not silently converted to Xray JSON. The implemented editor
contracts are specified in `docs/architecture/unified-core-editor.md`.
Per-host ingress overrides, unsupported arbitrary native grammar and actual
Node/runtime preflight are separate acceptance or owner tasks under #29/#30,
not implied by saving a Core document.
Operators can now copy a saved BlazeCore document, view which Nodes reference
its revision and delete an unassigned document after confirmation. The
Backend enforces revision CAS, permission checks and rejects deleting any
currently assigned document; no secret values enter the catalog response.
Standalone document creation does not require `nodes:read`; snapshot capture
and usage details do. CI verifies source behavior; DEV browser acceptance of
these new actions remains separate.

## AI workflow and verification

Read `AGENTS.md` and the task-specific rules from
[AI Agent Workflow](https://github.com/ArthurKoba/ai-agent-workflow).
On a new checkout enable the tracked hooks with
`git config --local core.hooksPath .githooks`; run `./scripts/verify.sh`
before attempting a push. CI runs the same repository-specific gate.

**Bootstrap limitation:** Passing these checks does not prove runtime
deployment compatibility, or complete the eventual Vue/HA migration.

Licensing note: GitHub root MIT `LICENSE` does not replace the upstream copyleft license applicable to derived code. See `LICENSING.md` and `LICENSE.UPSTREAM`.

**Memory-constrained development:** in a container limited to 2 GiB, run
`WAYLANE_LOW_MEMORY_TYPECHECK=1 ./scripts/verify.sh`. This performs a
pinned native TypeScript 7 preview check (single-threaded) plus the actual
Vite build. It does **not** claim parity with the repository's TypeScript 5.6
compiler: GitHub Actions runs the unchanged full TypeScript 5.6 check.
