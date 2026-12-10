# Local WayLane editor development (FastAPI + Vite HMR)

**WayLane is a standalone KobaProduction panel.** This launcher is a local
browser/UX test environment, not part of Intens, Koba Coolify or any running
VPN data plane. It reuses the real React frontend and FastAPI backend in this
repository, with an independent, synthetic SQLite fixture. No Docker,
remote PostgreSQL, Agent/Node, or production/DEV credentials are required.

From the canonical WayLane repository checkout, use the same local lifecycle
as an agent development stack:

```sh
python3 scripts/ui-review/agent-local.py setup
python3 scripts/ui-review/agent-local.py up
python3 scripts/ui-review/agent-local.py status
python3 scripts/ui-review/agent-local.py check
```

`up` starts FastAPI **only on** `127.0.0.1:8321`, then live Vite with React
HMR **only on the private IPv4 interface** routed to the separate Internal
Playwright Chromium container (default port 5174). The frontend proxies
`/api` and `/sub` to its own loopback FastAPI; no remote backend is used.
The script prints the actual **Playwright MCP URL**, for example
`http://10.x.x.x:5174/#/nodes/cores`; use the printed address rather than
`127.0.0.1` from Chromium. This IP is discovered from the current local
network route, not a guaranteed address on the operator's physical LAN.
External access requires an independently approved network boundary; the
launcher never enables wildcard binding or publishes the port.

The first `up` populates `.runtime/agent-local/waylane-ui-review.sqlite3`
with an independent owner and synthetic Node/event records. The owner login
is written exclusively to `.runtime/agent-local/owner-credentials.json`
(mode `0600`); the separate Fernet key is in `.runtime/agent-local/vault.key`.
Authenticate through the normal panel login using those *local* credentials,
never copy them into the chat or a deployed environment. The local fixture's
lifecycle is isolated from the older `.runtime/ui-review` test database.
Changes to saved BlazeCore/Xray documents are **real API writes in this local
fixture**, but no real Agent or VPN Core is connected, so applying to an
actual Node and network traffic are out of scope.

The launcher refuses conflicting/unowned ports or PID identities, preserves
existing data and processes across repeated `up`, and checks backend health,
Vite output, the tokenized Vite HMR WebSocket handshake (HTTP 101), JSON
API proxy and the current BlazeCore local schema. Logs and private PID records live under
`.runtime/agent-local/`; they are not Git-tracked. Neither `setup` nor `up`
resets a previous local database or credentials. `check` is a one-off check,
not a recurring monitor. After frontend/backend changes, rerun `check` and
use Internal Playwright for real route, viewport, keyboard and console checks.

To stop **only launcher-owned** local processes and preserve all fixture data:

```sh
python3 scripts/ui-review/agent-local.py down
```

**Preconditions:** existing Bun dependencies in `services/frontend/node_modules`
and Python 3.14 environment in `services/backend/.venv`, installed using the
repository's locked toolchains. The launcher reports missing dependencies
rather than changing another checkout or starting unverified services.
The manually operated `start-backend.sh` and `start-frontend.sh` remain
available for legacy UI-review use; manual Frontend now defaults to loopback
instead of the unsafe wildcard listener.

---

# Isolated local WayLane UI review

This is a browser-test fixture for the **real React/Vite frontend and FastAPI
Backend**, not a replacement for staging or a VPN/Core network acceptance test.
It never connects to a production database, Coolify or a real Node, and it
never starts the Agent, rootless Docker or a VPN Core. This keeps interface
iteration independent from CI/CD and the VPN infrastructure.

**Prerequisites:** existing locked Bun/node dependencies under
`services/frontend/node_modules`, Python/uv environment under
`services/backend/.venv`; the repo's supported toolchains. Two terminals
in the same authorised workspace:

1. From the repository root run `scripts/ui-review/start-backend.sh`.
   It verifies the **exact** private SQLite path inside ignored
   `.runtime/ui-review`, seeds an owner, two synthetic Node states and six
   example WSS events, and maintains a private, synthetic Fernet vault key in
   `.runtime/ui-review/vault.key` for local write-only credential tests.
   It then runs FastAPI on `127.0.0.1:8321` with its
   lifespan disabled (so no scheduler, workers or periodic jobs).
2. From the repository root run `scripts/ui-review/start-frontend.sh`.
   Vite serves the interface on port `5174` with hot reloading. Only when
   `WAYLANE_UI_REVIEW_API` exactly equals the local loopback Backend does Vite
   proxy `/api/` and `/sub/` to the fixture; never proxy live credentials or
   a production API through this dev server.
3. Open that Vite page using the already-authorised local Playwright browser
   session and log in with the **synthetic** credentials from
   `.runtime/ui-review/owner-credentials.json` (`0600`, ignored by Git).
   Never print or commit those credentials. Exercise `/nodes`, its
   **Add node** dialog, `/nodes/logs`, direct navigation and mobile viewport.
4. Stop each foreground server when finished. Keep the ignored test database
   only if follow-up UI work needs the same scenario. Neither command deletes
   or resets any existing database, credentials or live server resource.

## Core Editor browser acceptance (required for Core Editor UI changes)

Use the same isolated FastAPI + Vite fixture **before publishing** Core Editor UI
changes; a TypeScript build or component unit test is not an interactive
browser acceptance. With the synthetic owner in Chromium, open
`/#/nodes/cores`, create an Xray core and REALITY preset, and exercise:

- Manual REALITY inbound: generate X25519/Short ID, supply server name and
  target, save the inbound and the core, then reopen it.
- Switch the saved inbound to the managed preset, verify the persisted
  `waylanePresetId` and absence of inline `privateKey`, then reopen the form.
  Its selected preset must be shown without a second selection.
- Return to manual with a **new synthetic** key and confirmation; the
  authenticated Backend must remove the binding only after validation.
  An assigned Node/core pair must reject preset changes rather than
  silently rotate working VPN credentials.
- Open the preset-management link in a fresh tab. It must navigate to the
  hash-based `/nodes/presets?kind=reality` route and show the REALITY preset catalog.
  Check the selector and modal at narrow mobile and desktop viewport widths.

Keep the tested database, screenshot and browser state synthetic, and never
interpret this fixture as a real Node, REALITY handshake or WAN routing test.

**Acceptance scope:** Node creation and invitations are real API operations
only in the isolated SQLite fixture; the local Node entries and WSS events
are synthetic. No real tunnelling, Agent update, registry pull or Core
connectivity is asserted. Such acceptance remains a separate runtime gate.
