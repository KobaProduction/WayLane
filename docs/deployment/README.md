# WayLane deployment — current topology

The active **development** deployment on Coolify Koba / `tambov` is owned
by [deploy/README.md](../../deploy/README.md). That document is canonical
for resource names, installation, network topology, secrets, and acceptance.
Do not use the old two-app proposal or the root all-in-one Compose to modify
the active resources.

- **WayLane / Dependencies** — PostgreSQL 17; manually deployed, never
  restarted merely because an application source file changed.
- **WayLane / Backend** — private `waylane-api:8000`; no public domain,
  private HTTP listener deliberately set via `UVICORN_HOST=0.0.0.0`,
  reached through the private predefined network only.
- **WayLane / Frontend** — public HTTPS `dev.waylane.koba.nexus`,
  Coolify route declared by `SERVICE_URL_FRONTEND_8080: /`;
  Nginx serves UI, proxies `/api/`, `/sub/` and binary WebSocket to Backend.
  Browser diagnostic events go to the authenticated Backend API, which exports
  to SigNoz as `WayLane/frontend`; no Nginx log exporter or collector is used.
  `SERVICE_FQDN_FRONTEND_8080` is **not** an operator input or required
  second public-domain directive.
- **WayLane / Node** — separate, manual-only Coolify runtime on
  `tambov`, sourced from `/deploy/node/discovery` and
  `/docker-compose.yaml` in Raw mode. Bootstrap exited 0; stable non-root
  Agent and nested Node are running/healthy, approved through a real
  Discovery invitation (subsequently revoked). Backend PostgreSQL
  confirmed WSS-delivered `machine_metrics` and recent `last_seen_at`
  both before and after a controlled Agent restart. The Classic profile
  remains an alternative. The Node has no public management domain, no
  system Docker socket. One non-public Xray `26.10.21` desired
  generation has been applied and validated with local SOCKS5 HTTPS
  traffic (`200` from example.com). Public VPN client TCP/UDP traffic
  and subscription provisioning still require acceptance.

Frontend and Backend DEV deployments use the connected GitHub App and
independently deploy on `main` pushes matching the **persisted** Watch
Paths `services/frontend/**` and `services/backend/**`. The canonical
resource map and operator verification steps are in
[deploy/README.md](../../deploy/README.md). Dependencies (PostgreSQL)
and Node/Agent remain manual-only; ordinary application changes must
not redeploy them.

Production releases, migration, node runtime and data recovery retain their
own acceptance boundaries. See
[Node deployment](../../deploy/node/README.md) and
[Compose alternatives](../../deploy/compose/README.md).

For disposable local acceptance, see the [two-image ingress rehearsal](local-image-pair-rehearsal.md).
