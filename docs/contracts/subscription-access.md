# WayLane Subscription Access — product and execution contract

**Status:** normative target contract for WayLane subscription delivery; implementation
status and acceptance evidence are tracked below. **Owner:** WayLane Backend
(`services/backend/app/subscription/adapters/public_feed.py`, `app/subscription/`,
`app/models/settings.py`); browser/admin consumers are owned by WayLane
Frontend (`services/frontend/src/features/subscriptions/` and
`services/frontend/src/pages/`). The Backend OpenAPI owns the HTTP schema.

**Why this exists.** A subscription URL is both a configuration feed for VPN
applications and an information page for a browser. Invalid/expired/unpaid
subscriptions and device-limit denials must be communicated **in the format the
particular client understands**, so the client can replace its outdated feed
with an explanatory *nonworking* configuration rather than silently retaining
old nodes. This is **presentation**, never authorization. The old standalone
Subscription Firewall provided the initial idea; it is **not** a second
configuration owner, reverse proxy, bot check or fallback.

## 1. Product and ownership decisions

1. **One configurable module:** `Subscriptions → Access` owns client
   classification/format rules, native headers, browser presentation,
   admission settings, denial-reason response rules, translated notices,
   and the device delivery journal. Administrator accounts own both webhook destinations. `Subscriptions → List / Groups / Hosts`
   remain in the same product navigation area.
2. **One access snapshot** covers `settings.subscription` plus `settings.hwid` on the same row. Its
   `rules` (`SubRule`), `response_headers`,
   `browser_display` and `response_policy` are one
   configuration document; updates use `GET/PUT /api/subscription-access`,
   an ETag and one database transaction. An ETag protects against *two
   browser tabs of one administrator*, not only multi-admin deployments.
   Other generic-settings APIs cannot write subscription or HWID config.
3. **No legacy compatibility layer:** no independent
   `subscription_firewall_config` or `subscription_response_policy`
   tables, no service proxy or incoming bot admission webhook, no parallel
   scenario editor or backwards-compatible routes. Only the durable
   `subscription_device_events` outbox is separate, because it stores
   historical events rather than configuration. The old schema migration
   intentionally discards old policy settings; do not claim a data migration.
4. **Subscription is the identity:** `subscription_uuid` (UUIDv4), not
   username, email or numeric user ID. Commercially managed subscriptions
   still use Core-synchronized entitlement/policy revisions where
   applicable. Existing Admin ownership/RBAC relationships are a separate
   architecture topic; the subscription delivery module does not introduce
   additional admins.
5. **Device count remains on the subscription** with system/role defaults.
   Group-level device accounting was considered but **not approved**; do not
   silently introduce it. An explicit `hwid_limit=0` means device counting
   is disabled for that subscription.
6. **Security:** `User-Agent` and `Accept` are client presentation hints
   (both spoofable). They are not authentication and do not revoke VPN
   credentials already distributed to a node. A deny-only/inert
   `HTTP 200` must never be treated as an entitlement grant.

### Operator catalog and subscription details

The catalog is for comparing subscriptions and selecting rows for bulk work.
Opening a subscription from the table or cards leads to that subscription's
details. The selection checkbox does not open the editor. Do not put
per-subscription device, link, copy-ID or credential controls in each row.
Bulk operations apply to the explicitly selected records; an action in
details applies only to the open subscription, regardless of table selection.

Offer device management, subscription links and copying the feed link inside
details. Show mutations only for the corresponding operator permission
and ownership policy. Opening details is not permission to change them.
In particular, local VPN enable/disable, quota reset and editable fields
must respect the standalone/Core boundary. Offer one full access reissue
and a separate, temporary migration. Confirm the consequences of each.

The details response for the **currently open UUID**, not a previous row's
cached state, determines entitlement and available actions. Do not show
actionable stale details while a different subscription is loading or when
its read fails. Closing an auxiliary dialog returns to the same subscription.

The list and details show the last accounted traffic and the last recorded feed refresh separately. The operator catalog test covers both timestamps and a failed SSE-triggered refresh. A temporary read error hides stale actions and preserves the draft until a successful retry for that subscription. The owner can open a seven-day per-node report for the current subscription.

The operator device list shows measured WireGuard and AmneziaWG upload,
download and distinct peer count across retained hourly records for each
registered device. The opaque device label is scoped to the subscription
and the specific registration, including its creation time. Removing a
device and registering another within the same hour does not transfer
previous measurements. Shared proxy traffic stays at subscription level.
Devices without matching samples omit the breakdown. This history is
independent of quota resets and never changes billing or public feeds.
Only the owner can drill down to a peer on a specific node and subscription.
[Imported static devices](../wgdashboard-import.md) carry a separate dated
WGDashboard snapshot. Its counters never enter the hourly series or quota.
Staging preserves the applied configuration until the listener can accept
managed peers. After handoff the panel authorizes devices using subscription
and group admission, checks the access generation, and sends site routes and
endpoint settings to capable Nodes. The owner can edit the device settings
with a revision precondition. A fresh matching receipt confirms the change. `tests/test_wgdashboard_import.py` covers
matching, replay and separation of archive counters from device measurements.
Synthetic coverage lives in `tests/test_traffic_ranking.py` (backend),
`tests/integration-subscription-access.mjs` and `tests/statistics-split-routes.mjs`
(frontend). Physical client acceptance remains separate.

The list and details show a single subscription status, expiry, usage and
device limits. A standalone subscription with no payment check displays its
technical state. The default stored `payment_required` value alone does not
indicate an invoice. Payment and device webhook controls belong to the
administrator account. There is no per-subscription exemption or checkout UI.

### Stable subscription URL

WayLane issues a single primary feed URL, `/sub/{public_uuid}.{signature}`. Format selection
uses the first matching User-Agent rule. Format suffixes are invalid even
for a valid signed token. Happ receives an inert invalid-link notice with
HTTP 200 on these paths. Other clients receive 404. The separate metadata
operations `info`, `raw`, `apps` and `usage` keep their existing paths.

The public UUIDv4 initially defaults to the internal subscription UUID. The
internal row identity stays fixed for Core, HWID, usage and groups. A full
access reissue requires `revoke_sub`. One transaction replaces the public
UUID, signing nonce, generation and VPN credentials, clears the migration
binding and requests reconciliation. Old links fail immediately. Existing
VPN credentials stop working as the nodes apply the new configuration.
Validate the public origin before revocation. The single and bulk operations
share these guarantees. There is no independent code or public UUID editor.

### Temporary migration

In **Subscriptions → Links**, paste the subscriber's earlier address into
**Previous link** to bind or replace it without changing the primary.
Replacement requires confirmation. The existing mapping remains in effect
until verification succeeds. Unlinking stops delivery. An operator can
explicitly bind a verified address again until a full access reissue.

**Create new link** retains the exact current signed WayLane URL and issues
a new public UUID and signature. For a domain move, do this before changing
the public origin, then distribute the new URL.
Keep the old DNS and TLS endpoint pointing to WayLane. Forward the original
host, scheme and path through a trusted proxy. Redact bearer paths in logs.
Keep `WAYLANE_TLS_SECRET_KEY` stable for encrypted address storage.

- One old address is supported per subscription. The deadline defaults to
  seven days. The editor displays local time and sends UTC. Ending migration
  clears the binding. Last use records a successful response without implying
  the client saved the new address. Previously unbounded links require an
  explicit deadline and successful verification before serving again.
- On lookup, check the exact canonical address digest, expiry and proof.
  A manually supplied WayLane URL must use the configured origin and feed
  path or exactly match the existing binding. Verify its signature against
  the subscription's earlier issuing generations with its current nonce.
  The encrypted binding records the verified generation for a single
  verification on subsequent requests. Previously stored URLs without
  generation metadata use the immediately preceding generation for WayLane.
  Only generations at or above the subscription's migration floor qualify.
  Upgrade `ce8a4b032e21` sets that floor to the current generation. Existing
  primary URLs remain valid. Earlier WayLane links, including stored aliases,
  cannot be distinguished from revoked links and stop qualifying at upgrade.
  Full reissue rotates the nonce and advances the floor to the new generation.
- PasarGuard requires a signed export from a trusted issuer that verified
  original issuance and ownership. Never sign arbitrary operator input.
  Configure `WAYLANE_PASARGUARD_MIGRATIONS_FILE` with the path inside the
  backend container to a UTF-8 JSON object keyed by internal subscription
  UUID. Each value contains integer `generation`, lowercase `url_sha256`
  of the canonical old URL and timezone-aware ISO 8601 `valid_until`.
  Place the raw detached Ed25519 signature over the exact bytes at
  `<path>.sig`. Set `WAYLANE_PASARGUARD_MIGRATION_PUBLIC_KEY` to the
  standard Base64-encoded raw public key. The issuer keeps its private key.
  Missing or invalid proof disables the binding. Its deadline cannot exceed
  the signed deadline. A reissue invalidates the signed generation.
- Use HTTPS and a path prefix with a URL-safe token of at least 15 characters.
  No queries, fragments, credentials, reserved panel paths or format suffixes.
  Plain HTTP is local-only. Host case, default ports and a trailing slash
  are normalized. WayLane never contacts the submitted URL.

### Successful legacy_link event

Run the usual access checks, including client selection, payment, device
limits and HWID. After successful admission serve the real configuration.
The `legacy_link` success preset adds a localized reminder to refresh and
manually replace the old link if the message persists. Preserve any configured
announcement and respect header placement. Happ additionally receives
`sub-info-text` and the current primary URL in HTTP `new-url`. The latter
is omitted for other clients, refusals, metadata and primary requests.
The next primary Happ refresh clears the message. The simulator can preview
this event without issuing a link. Denials take priority over the reminder.

`GET /api/subscriptions/{uuid}/link` returns the primary URL. The plural
`/links` endpoint requires read permission for GET and update for PUT.
Send the current public UUID, generation and `link_revision` from GET.
Every successful edit of a binding, including removal and expiry changes,
advances the revision under the subscription lock. A stale PUT returns 409
without restoring a prior binding. Editing the binding alone preserves VPN
credentials and generation. Use
`keep_previous=true` with null legacy URL for WayLane migration. Otherwise
submit an earlier signed WayLane or verified PasarGuard address, the saved address for deadline edits,
or null to end migration. A stale public UUID or generation returns 409.
Link responses use `Cache-Control: no-store`. Successful saves stay on Links.

## 2. Request pipeline and required order

The following describes the **target logical sequence**. Cheap client
classification may happen before token lookup so a denial can later be
rendered appropriately; no client-supplied field may grant access.

1. **Classify presentation.** Inspect User-Agent and Accept. Choose browser HTML vs a native VPN client; identify format
   (`links`, `links_base64`, Clash/Meta, sing-box, Xray, WireGuard, etc.)
   using ordered `SubRule` rules.
   Unknown clients receive a configurable unsupported-client outcome.
2. **Validate subscription identity.** Verify the current public UUID and signature
   or resolve an exact, unexpired legacy feed binding. Both yield the internal
   subscription UUID. Invalid, revoked or nonexistent tokens produce the internal
   decision `invalid_link` (404). Happ always receives an inert 200 on feed GET.
   A token failure can never produce a working subscription.
3. **Check local technical and commercial admission.** After validating the
   token and loading the WayLane record, enforce provider-owned `status`,
   expiry and traffic quota first. These checks are final and never invoke or
   defer to an external service. Core-managed subscriptions (a positive
   entitlement or policy revision) follow their committed entitlement. A
   local administrator cannot override a Core refusal. Suspended, expired
   and cancelled entitlements stay denied. Active entitlements are allowed.

   For a standalone `payment_required` record with both revisions at zero,
   the owner's payment switch defaults to off in every environment. The
   absence of an owner or settings row has the same effect. Enabling
   `commercial_access_webhook.enabled` requires an endpoint and signing key.
   A signed request then requires HTTP 204 for this request only. HTTP 403
   denies, and timeouts or unexpected answers fail closed with internal 503.
   No result is cached or written as a local entitlement. Durable Xray and
   BlazeCore admission uses the same default-free rule or committed active
   entitlement. A successful one-request check cannot provision a node.

   `GET/PUT /api/admins/{admin_id}/subscription-settings` requires the
   administrator's own session or the panel owner's session. Commercial and
   device integrations have independent enable flags and URLs. The commercial
   timeout is 1–10 seconds. Only the panel owner may approve private targets.
   Public destinations require HTTPS. Delivery pins the validated address.
   The administrator's write-only signing secret is encrypted under a key
   derived for that administrator from `WAYLANE_TLS_SECRET_KEY`.

   The commercial receiver contract is a POST with the compact JSON body
   `{"subscription_uuid":"<UUIDv4>"}`. WayLane signs the exact UTF-8 body
   using HMAC-SHA256 over these bytes in order: the purpose prefix
   `intens:waylane:subscription-access:v1`, a newline, the Unix timestamp in
   seconds, another newline, then the exact body. Headers are `X-WayLane-Timestamp` and
   `X-WayLane-Access-Signature: sha256=<64 lowercase hex>`. Core accepts a
   timestamp within 30 seconds and compares the signature in constant time.
   The receiver returns `204` for commercial allow and `403` for commercial
   denial; any other response, including authentication/validation failures,
   is treated by WayLane as an unavailable decision (`503`). The webhook
   receives only the canonical subscription UUID, never the native token,
   HWID, user session, email or client IP.

4. **Resolve format availability.** For a valid subscription, reject an
   explicitly blocked or unsupported format before registering devices;
   default secure outcome is `406`. Failure representation can explain
   supported applications, but must never fabricate a working VPN node.
5. **HWID admission, if enabled.** Compute the effective subscription
   limit and global/role settings. When **strict device admission** applies,
   missing `X-HWID` is a denial and must not silently bypass a positive
   device cap. A known HWID is admitted without consuming another slot.
   A new HWID is atomically registered only if the limit permits it. Device
   metadata changes are updates, not new registrations. A new device that
   would exceed the cap is rejected before config generation.
   Browser metadata may be viewable without HWID, but config copy/QR/import
   may not bypass a strict device limit.

   WireGuard and AmneziaWG share a separate per-subscription ceiling
   (`wireguard_device_limit`, default 4). An identified, registered device
   gets one address per eligible subnet and one device key. The subscription
   may reserve the first address before any device registers. Static peers
   and server addresses are excluded. When device tracking is off or no
   identity is available, never emit a shared tunnel key. If the tunnel cap
   is reached, retain eligible non-tunnel hosts in mixed feeds. A tunnel-only
   request denied by the cap must not register the extra device. Device
   deletion, reset and loss of group access release the corresponding panel
   bindings. Access reissue rotates device keys on the next authorized fetch.
   Only a running, applied BlazeCore document with negotiated peer delivery
   and compatible accounting can issue or renew device tunnel credentials.
   Node must negotiate peer usage and confirm the running Core supports
   traffic counters. A missing capability or incomplete snapshot prevents
   new grants and renewals. Empty withdrawals remain available. The current
   session must have a matching Core report and heartbeat within 35 seconds.
   Disconnect invalidates readiness without reclaiming device addresses.
   An identical subnet on another Core consumes capacity only for devices
   with membership in that Core's inbound tags. A tunnel-only
   request without a usable provider fails before registration commits. Mixed
   responses keep alternatives supported by the selected format, including
   confirmed endpoints. A WireGuard archive without a usable host fails
   before device admission. Standard Clash cannot use VLESS as a fallback.
   Capacity is 4096 device/listener pairs per Core, with at most 16 host
   routes per pair. A pending replacement reserves its candidate networks
   while the last confirmed profile retains its leases. Acknowledging
   removal of the final listener releases the obsolete bindings.
   With the negotiated `blazecore.wireguard-peers.v2` capability, the panel
   projects authorized leases for the confirmed document over the existing
   control stream. On BlazeCore 0.40 the Node applies a per-server diff of
   public keys and host routes without changing the runtime generation.
   An empty static peer list is valid. Identical renewals do not write to the
   Core. The Node drops unrenewed peers after at most 90 seconds of lease
   time while Node and Core management are available. If Node stays down,
   BlazeCore 0.40 can still accept peers until recovery. On 0.38 changing membership can
   interrupt sibling streams until the client handshakes again.
   `TestBlazeNativePeerOverlay` with the 0.40 binary exercises WireGuard and
   AmneziaWG with two servers per Core, including an open sibling stream
   during grant and revoke, and cleanup after loss of the Node process.
   This does not establish physical-device or mobile client acceptance.
6. **Emit device events.** Only when the owner enables delivery, register `device.added` / `device.updated`
   atomically with the device change, then enqueue signed outbound webhook
   delivery. Rejected new devices may produce
   `device.limit_reached`, rate-limited per subscription, without
   exposing rejected HWID. Deletion/reset have their own events.
   Delivery is at-least-once with retry, lease and receiver deduplication
   by event ID. An unavailable signing key records a failed attempt with
   backoff. No unsigned request leaves the panel, and other owners' events
   can proceed. Retries require the same current owner. Disabling delivery
   or replacing the destination cancels pending and leased retries. Migration
   never assigns historical events or old global endpoints to a new recipient.
   The receiving app owns Telegram/user notifications. WayLane
   does not send them directly. Do not emit a false `device.added` for a
   denied registration.
7. **Build response.** Only admitted requests produce usable configs in
   their native format, with the appropriate subscription usage, support,
   update interval and optional announcement headers. Otherwise pick a
   response rule by **reason + client match**, resolve message language and
   render the configured refusal response. A success-shaped HTTP response
   is not a successful admission decision.

Do not force all error rendering into the same phase: the reason can be
decided at an earlier stage (invalid token, commercial denial, unsupported
client, HWID violation). A single *presenter* renders them consistently.
HEAD and auxiliary `/info`, `/raw`, `/apps`, `/usage` preserve
token/commercial checks and the **real HTTP refusal**: they are metadata
or control endpoints, **not replaceable native configuration feeds**, so an
inert `notice_200` must not turn a commercial denial into successful
metadata/HEAD. Only public subscription GET may use the inert presentation after denial.

### Happ feed invariant

For Happ on subscription GET, **every application
outcome is HTTP 200**. This includes invalid links, blocked clients, rejected
formats, missing HWID, capacity limits, technical and commercial denials,
rate limits, unavailable checks and settings failures. Match the application
by User-Agent before validation. Platform is never an admission rule.
Neither Accept nor an administrator-defined status overrides this invariant.
HEAD and the named metadata routes are outside this invariant.

On failure send only Base64 inert links, UTF-8 encoded labels, Base64
`announce` and `sub-info-text`. Exclude conflicting sub-expire headers.
Successful primary refresh sets `sub-info-text: 0`. A successful old-link
refresh uses the localized `legacy_link` message. Keep the actual decision, internal
status and wire status in the refusal log and metric. Never enable VPN
access or register a device because the wire response was successful.
This guarantee starts at the application route. A gateway that terminates
the request first must pass these GETs through to the application.

## 3. Response policy and client behavior

The first matching client card wins by list order. Its primary and additional
User-Agent regular expressions are alternatives. A card block is separate from the message for that block.
Resolve presentation by reason on that card, then the first active existing
User-Agent response rule, then the common response, then the system default.
Existing active client-block rules retain their admission effect. Each outcome
can set a preset, per-language fields, safe static headers and an error status
(400–599) or a compatible notice. Happ always uses the notice.

- **Normal denial for other clients:** selected error status, localized
  text and allowed headers. Browser-denial HTML retains the actual status,
  escapes user-provided text and disables caching.
- **Inert 200 notice for other clients:** explicitly chosen for a compatible *text-link*
  client (not JSON/YAML/ZIP/binary formats or browser HTML). Return a
  Base64 or plain list of fake Shadowsocks entries with descriptive labels
  and an informational `announce`; no routable VPN endpoint, credentials
  or entitlement. The current inert address is TEST-NET-1
  `192.0.2.1:1`. Its intent is that the client **refreshes and replaces
  cached subscription content** with a readable message. Whether a
  particular installed app actually does that requires device acceptance.
  `Accept` negotiation follows the most-specific matching media range and its
  quality value. Q-values use the RFC form from 0 to 1 with at most three
  fractional digits; malformed values are treated as zero. Explicit HTML/XHTML
  selects browser presentation only when its effective quality is at least
  the effective `text/plain` quality; otherwise an acceptable plain-text
  representation may be selected.
  Explicit JSON/YAML/XML/ZIP/binary ranges block wildcard-only fallback to
  inert text. When one of those non-browser formats is present, `text/plain`
  or `text/*` must itself be explicitly acceptable. HTML/XHTML are handled
  by the relative-quality rule above; `q=0` is never an acceptance.
- **Commercial decline:** an unpaid/expired/denied subscription is
  commercially refused. Happ receives an inert HTTP 200 for every such decision. This must not register another device,
  expose a working host, bypass a Core decision or grant privileges.
- **Device decline:** strict HWID missing and device limit have separate
  reasons. A compatible client can receive inert 200, while Clash/sing-box
  can retain HTTP 403 with a meaningful message.
- **Unsupported client:** operator can explain that the client is
  unsupported and recommend configured apps (Happ, V2RayTun, etc.).
  Successful notice replacement is possible **only with a known safe
  client-readable representation**. An
  unknown client has no guaranteed parseable output; never promise its
  software imported the message. An unauthenticated 404 cannot be upgraded
  to a working configuration or used for token enumeration.
- **Headers and announcements:** preserve native profile-title,
  subscription-userinfo, update interval, support URL and client-specific
  announcement conventions. Never permit policy-defined headers to
  override authentication, transport, cache security, cookies, content
  type/length or CSP. Do not misrepresent YAML/JSON as a text-link list.
- **Localization** uses weighted Accept-Language (en, ru, fa, zh) and the
  configured default (initially English). WayLane has no saved subscriber
  locale. Resolve title, banner and labels separately from response override,
  preset translation, system translation, then English. System messages
  cover every reason in all four languages. Legacy notices require English.

### Required denial matrix

The table describes internal defaults and other clients. **All rows are
HTTP 200 on Happ feed GET**, regardless of configured options.

| Reason / decision | Default HTTP | Optional inert 200 | Required boundaries |
| --- | --- | --- | --- |
| Missing/invalid token | 404 | Compatible notice | No subscription identity, no real nodes |
| Payment required | 403 | Yes, compatible link client | No usable nodes or admission |
| Core-synchronized entitlement denied | 403 | Yes, compatible link client | The committed local entitlement is authoritative for delivery |
| Expired, disabled or suspended | 403 | Yes, compatible link client | Must keep actual access denied |
| Traffic exhausted | 403 | Yes, compatible link client | No more usable traffic/config |
| Required HWID missing | 403 | Yes, compatible link client | Never admit unknown device |
| New HWID over limit | 403 | Yes, compatible link client | Limit event, no extra device |
| Unsupported client/format | 406 | Conditional; see above | Never return usable config |
| Explicit client block | 403 | Only if rule allows | User-Agent is not secure identity |
| Rate limited | 429 | Conservative, rule-based | Rate limiting not bypassed |
| Core synchronization unavailable | No effect on already-committed local access; if a configured fallback check is needed, its internal status is 503 | Compatible notice | Only opted-in standalone payment checks call the owner endpoint |

## 4. Browser presentation contract

For validated subscriptions, a browser receives an informational HTML page.
Operators can independently toggle subscription UUID, status, traffic limit,
traffic used, expiry/hold dates, announcement text, its external/social URL,
profile title, support link, recommended applications and configuration
links/QR. The announcement URL must have its own toggle, independent of the
message text and the support URL. The chosen values
must be reflected in the HTML itself, not just the admin form. Hiding
configuration links also hides all alternate import URLs. Future independent
visibility of particular social links/usernames, custom text sections and
client-specific download links belongs **here**, not in a second Firewall
settings screen. Browser config copying remains subject to device policy;
presentation visibility is not an entitlement grant.

The `/apps` auxiliary endpoint uses the same `allow_browser_config`,
`browser_display.applications`, `browser_display.config_links` and effective
HWID admission policy as the HTML page. It may return download metadata with
blank import URLs, but it never reveals an alternate import URL when browser
copy is disabled or HWID admission is missing/denied. **HTTP verified**.

WayLane has no subscriber username or Telegram username in its UUID-first
subscription model; it does not display one. The browser identifier is the
subscription UUID and has its own visibility switch. `ADMIN_USERNAME` is a
format variable for configuration generation, not a subscriber identity.

For invalid/unpaid subscriptions, operator-defined localized refusals take
priority over a normal subscription page *only at presentation time*; no
config links may leak on a denial. No template may interpolate credentials,
private keys or administrative tokens. Browser pages use no-store caching.

## 5. Administration, API and data

- Navigation: `Subscriptions → List | Access | Groups | Hosts`; Access has
  common rules, client cards, presets, devices, browser, event history and
  simulator in one draft. Notification reminders retain their separate API. Navigation follows existing RBAC; a single
  administrator should not require artificial user-to-admin bindings to
  access these controls.
- `GET/PUT /api/subscription-access` is the authoritative document with
  optimistic ETag conflict `409`. Generic `/api/settings` cannot modify
  subscription config. Preview is non-authoritative and must label itself as
  a simulation, not an actual client refresh.
- The effective device limit is computed from per-subscription, global and
  inherited role settings; all clients use the same decision process. No second user/device database.
- The response-policy `rate_limited` reason can present an upstream HTTP 429,
  but WayLane currently has **no native subscription refresh rate limiter**.
  Do not invent a threshold or key (IP, token, or device); if request
  throttling becomes a product requirement, define its scope and limits before
  implementing it. Traffic quotas and HWID caps are separate controls.
- `subscription_device_events` outbox records events. It must not be used
  as a second configuration source. Webhook delivery settings reside in
  `admin_subscription_settings` independently of the global access snapshot.
- Historical schema migrations are retained for lineage, but deprecated
  tables, routes, bot integration and editor are not runtime fallbacks.

### Standalone subscription operator editor

An operator can create a group without inbound tags and a standalone
subscription without groups. An empty array clears the last assignment.
Omitting the array on edit preserves existing assignments. An empty group
grants no inbounds. Assigning a group later keeps the signed URL stable.
The development payment exemption is reported separately from the durable
entitlement and does not change commercial ownership or technical limits.

Single-target BlazeCore REALITY listeners can use per-inbound VLESS grants.
Switching a static listener to this mode explicitly replaces its fixed
UUID. The shared REALITY material preset remains attached. The listener
uses the same group membership and admission checks as managed XHTTP.

List and card views share the same UUID-based detail action. The panel loads
`GET /api/subscriptions/{uuid}`; it offers a policy edit only for a standalone
row that is inside both the operator's read and update scope, and only when
manual editing is allowed by the role. `PATCH /api/subscriptions/{uuid}` accepts
the exact version loaded by that view plus only changed group assignments,
expiry, traffic limit, or device limit. The current row is locked before the
scope, authority and version checks. Missing or stale versions are rejected;
the browser keeps its draft on conflict. No entitlement, identity, ownership,
credentials or Core revisions can be edited through this route. Managed policy
continues to require the separate given Core service-key route.

`GET /api/subscriptions/group-options` provides only active names and IDs
inside the operator's group allowlist, with pagination and search. It requires a
subscription create/update grant and either full or lightweight group read,
not broad group metadata access. Create/edit revalidate newly assigned groups
on the server; unchanged disabled or out-of-scope memberships are not dropped
from drafts. Opening authorized group creation in a separate tab leaves the
subscription draft intact. These are local operator controls; they do not
demonstrate a deployed node applying an updated generation.

### Host visibility

An unarchived configuration supplies host choices when assigned to an approved
Node or when an operator enables **Show in hosts list** for an external server.
This option defaults to off. It does not grant group membership, deploy the
configuration or verify external connectivity. Archiving takes precedence over
the option and requires zero linked subscriptions, including disabled ones.
Hosts retain their inbound tags for repair. A tag without an eligible source
is unavailable for selection and the host is omitted from subsequent feeds.
Restoring a configuration preserves its manual visibility setting. If another
eligible configuration provides the same tag, that tag remains available.

A host marked `balancer_only` is never listed as a standalone connection in
any format. Xray JSON may include it inside an active balancer with at least
two authorized, usable members. The client receives the member settings
inside that profile. This flag controls presentation, not secrecy or access.
Disabled hosts remain excluded. For ordinary hosts `hide_members` suppresses
standalone entries only after the combined profile was built successfully.

### Migration and rollback

Download the saved snapshot in Defaults before editing. The editor projects
version 1 into a version 2 draft. It copies a known catch-all to a dedicated
Happ card immediately before that fallback when no Happ rule exists. It
preserves the original target, headers and priority of other clients.
Legacy notices become preset translations. Independent matchers stay ordered
and visible for operator review. Check repeated patterns and rules below a
catch-all, then use the simulator to inspect all matches for representative
agents. No write occurs until Save. To roll back, restore the backup into
the draft, review it and save against the current ETag. To restore the exact
old JSON schema, PUT the original config and hwid with the latest ETag before
rolling back the application. Protect backups like any other admin settings.

## 6. Required acceptance and evidence

**No green-test count equals full product acceptance.** Each entry is
independently verified; pending entries remain pending across agent handoffs.

| ID | Acceptance scenario | Current evidence / status |
| --- | --- | --- |
| SA-01 | Signed valid link; native Happ/V2RayTun/ClientHub/Clash/Meta/sing-box on the universal URL contain actual syntactically valid nodes | HTTP integration `tests/api/test_subscription_access.py` passed on synthetic Core. `tests/test_amneziawg_core.py` verifies separate addresses, server keys, ports and obfuscation for two AmneziaWG profiles in one archive. `tests/test_blazecore_tunnel_grants.py` checks panel admission, WSS messages, last-listener removal and concurrent PostgreSQL receipts. Node `TestBlazeNativePeerOverlay` verified two AmneziaWG listeners on isolated BlazeCore 0.38 with live traffic, renewal, removal and expiry. Physical device import pending |
| SA-02 | Invalid links return 404, Core refusal stays final and Happ receives an inert feed | `tests/api/test_subscription_uuid_access.py` and `test_subscription_access.py` cover signed links, refusals and HWID gating. |
| SA-03 | Payment and device events default off and follow the owner independently. A standalone payment webhook 204 is request-only, 403 denies, and failures are closed. | `test_owner_payment_and_webhooks_are_scoped` checks two accounts, stale settings rejection with HTTP 409, 204, 403 and a final Core denial. `test_migrated_denial_never_calls_owner_payment` checks HTTP 403 without a webhook for suspended and expired accounts with zero revisions. `test_device_webhook_delivery_timescale.py` checks ownership, destination changes, address validation, deletion and delivery to a second owner when the first key is unavailable (batch size one). The late-event case changes recipients twice in a separate transaction. The old route cannot be claimed, retried or requeued and is cancelled. |
| SA-04 | Expired/traffic/blocked/unsupported/rate-limited reasons with correct status, custom notice, language, no usable nodes | **HTTP verified for payment/HWID/expiry/traffic and unsupported client; engine verified for client block, locally synchronized entitlement, generic and upstream 429 presentation.** Native-only BlazeCore XHTTP usage eligibility is covered by `tests/test_blazecore_native_accounting.py` and `tests/test_node_blazecore_profile.py`; an applied epoch/profile and matching managed credential digest remain mandatory even without direct TLS ports. Live DEV billing after rollout is not yet accepted. Native subscription refresh rate limiting is not implemented and needs an explicit threshold/identity policy before development |
| SA-05 | Strict per-subscription HWID requires identification, admits known device, atomically adds new one under cap | **HTTP verified**: a positive cap requires HWID even with `forced=false`; anonymous browser and `/apps` return no import URLs; known HWID is admitted. `tests/api/test_subscription_wireguard_allocation.py` checks device keys, distinct addresses, the shared cap, mixed feeds, deletion, reset and group removal. `tests/api/test_xray_wireguard.py` checks denial before registration without a provider; `tests/api/test_subscription_uuid_access.py` confirms an admitted synthetic Xray-only feed returns 503 for WireGuard without a confirmed BlazeCore provider while other compatible formats remain available. `tests/test_blazecore_tunnel_grants.py` covers peer-frame limits including final readings, missing Node and Core accounting support, sing-box fallbacks, stale reports, reconnects and epoch recovery. `tests/api/test_subscription_client_formats.py` verifies device keys against the registered public key. Real devices not tested |
| SA-06 | `device.added` / `device.updated` / `device.limit_reached` delivery with dedupe/retry | Local outbox and signed receiver tests passed; external receiver interoperability pending |
| SA-07 | Browser controls affect rendered HTML, including metadata-off/config-only, links-off, apps-on; no import URL bypass | **HTTP verified:** metadata visibility, support link remains independently visible when announcement URL is hidden, independent announcement text/link, app list, config/QR and `/apps` import URL gates follow the same browser/HWID policy |
| SA-08 | Uniform refusal presentation for GET/HEAD/info/raw/apps/usage where meaningful | **HTTP verified:** native GET requests may replace a denial with inert notice; HEAD/info/raw/apps/usage retain actual commercial `403` even when native GET has a notice rule. Accept tests cover RFC qvalue syntax, most-specific media ranges, HTML/plain-text preference, `q=0` and wildcard fallback |
| SA-09 | Four system languages and independent field overrides | HTTP matrix and draft precedence tests, English system fallback |
| SA-10 | Unsupported client gets useful installation recommendation in safe available representation | **HTTP verified:** unknown User-Agent with valid token gets default 406 or explicitly configured inert Base64 200 (recommend Happ/V2RayTun); unconfigured non-Happ invalid token stays 404. Real unknown applications may reject Base64 and require device acceptance |
| SA-11 | Combined settings use one owner, one persistence document, stale ETag 409, no old runtime APIs | Implemented and tested; production/deployment not claimed |
| SA-12 | Real client imports and refreshes inert 200, displays message and drops obsolete nodes | Happ 4.1.3 Windows verified with synthetic data below. Mobile and V2RayTun pending. |

**2026-12-16 local acceptance.** FastAPI tests cover all refusal reasons
on both Happ GET paths in four locales, real signed test subscription
delivery, rejection of format suffixes, device caps, early denial vs preview,
atomic HWID access edits and rollback. Chrome with the local API retained a
card edit across tabs, saved, reloaded, checked the actual invalid-link GET,
reset the override and checked six panels at 390px. A stale second tab
received 409, displayed changed paths and kept its own text. Download,
change, restore and save reproduced the original config and HWID objects.
The local Vite proxy returned 200 directly for Happ on empty, invalid,
unknown-format and trailing-slash feed paths. Metadata retained its
real refusal. Happ Windows 4.1.3
(604) imported an isolated loopback fixture using the feed router and real
presenter, with a synthetic admission outcome and inert initial/restored
nodes. Device limit, payment, invalid link and service unavailable refreshed
the displayed message and replaced the old node. Restoration cleared the
banner and restored the test entry. No VPN connection was made. This does
not verify mobile rendering, actual tunnel connectivity or upstream ingress.

**Evidence owners (keep these aligned with the acceptance IDs):**

- Operator link editor. The isolated browser fixture in
  `services/frontend/tests/integration-subscription-access.mjs` covers
  cancellation, both choices for the current address, the next generation
  on a second update, and keeping Links selected after a save. It checks
  the UI and request bodies only. Live subscription credentials were unchanged.

- SA-01 standalone group membership. The API tests in `test_group.py` and
  `test_standalone_subscription_editor.py` cover empty selections and
  reassignment. A local signed Happ request yielded one VLESS REALITY
  host on BlazeCore. Xray bundled with Happ reached an HTTPS site through
  that host. Detaching the last group emptied the feed and the previously
  issued credential stopped connecting. Reassignment restored HTTPS on
  the same URL. This loopback test used standalone DEV admission. Import
  through the Happ UI and external network access remain unverified.

- SA-01 built-in client formats. The delivery path builds client documents
  without an editable template catalog or per-host format overrides.
  `tests/api/test_subscription_client_formats.py` exercises subscription delivery,
  and `tests/test_xray_loopback_migration.py` checks local Xray listeners.
  Real client import and refresh remain separate acceptance steps.

- SA-01 balancer visibility. `services/backend/tests/test_subscription_balancer_projection.py`
  covers standalone suppression, incomplete groups and Xray membership.
- SA-01 Xray JSON. `test_host_balancers.py` and `test_host_xhttp.py` check
  flat outbound settings for VLESS, VMess, Trojan and Shadowsocks, including
  distinct credentials for each member of a balancer.
- SA-01 managed XHTTP hosts. `services/backend/tests/test_host_xhttp.py`
  checks client transport options, per-listener VLESS encryption, profile
  revision changes and omission of private server settings.
- SA-01 host visibility. `services/backend/tests/api/test_host_visibility.py`
  covers a signed feed with an external Xray host, archive exclusion, restore
  and immediate changes with a populated response cache. The SQLite and
  PostgreSQL fixtures in `tests/test_core_config_archive.py` cover assigned
  Xray, BlazeCore and portable profiles. The SQLite tests
  `test_assigned_hosts_keep_listener_snapshots_and_exclusions` and
  `test_cached_and_cold_feeds_use_assigned_path_until_apply` cover assigned
  snapshots, external publication after detachment, and the XHTTP path in
  the host manager before and after Apply. Real client refresh remains separate.

- `test_detail_actions_use_the_target_owner_for_each_scope` verifies that
  subscription details expose actions scoped to the target administrator.
  An operator with global read access and own-only changes can inspect
  another administrator's subscription but cannot reset its devices.
- `services/backend/tests/api/test_subscription_access.py` — public signed
  token, synthetic valid formats, strict HWID, browser visibility,
  payment/expiry/traffic denial, unknown-client notice and auxiliary routes.
- `services/backend/tests/test_subscription_delivery_policy.py` —
  response-rule matching, inert payload safety, language fallback, refusal
  reason matrix and prohibited header/status combinations.
- `services/backend/tests/test_subscription_migration_floor.py` applies
  the migration to SQLite fixtures and checks manual binding and direct
  verification after a pre-upgrade revocation that retained the same nonce.
- `services/backend/tests/test_subscription_mutation_order.py` — concurrent VPN
  reissues preserve their individual link generations; scheduled expiry and
  quota review recheck current state without undoing a committed renewal.
  Exercised with synthetic SQLite and PostgreSQL. Existing saved-link
  migration, signed PasarGuard proof, successful warnings, refusal precedence,
  primary clearing and missing-origin handling are covered in
  `tests/api/test_legacy_links.py`, including stale edits after removal. Real Happ automatic URL replacement
  and physical-device warning visibility still require client acceptance.
- `services/backend/tests/test_node_xray_billing.py`,
  `test_node_blazecore_access.py`, `test_subscription_reset_admission.py` and
  `test_subscription_bulk_reset_admission.py` —
  a quota crossing commits its durable refresh request with accounting;
  a scoped single or selected bulk traffic reset records one only if Xray
  admission changes. Its locked selection preserves ownership and usage
  when a billing report or ownership transfer runs concurrently.
  Offline tests cover rollback, receipt replay and a bounded refresh of
  over 256 managed Nodes, not deployment or remote application of a generation.
- `services/backend/tests/test_subscription_device_events.py` plus
  `test_device_webhook_receiver_integration.py` — durable registration
  events, delivery signing/retry and limit notification behavior.
- `services/frontend/src/features/subscriptions/response-policy-contract.test.ts`
  and locale coverage tests — editor validation and RU/EN/FA/ZH labels.
- **2026-12-14 local Frontend UI verification (shadcn CRUD redesign):**
  `services/frontend/scripts/verify.sh` passed (pinned vendor kits,
  focused UI tests, TypeScript and production Vite build); separate `bun test`
  run reported 572 passed / 22 skipped. Internal Playwright on the isolated
  FastAPI/Vite stand verified the response-rule create/read/update/delete
  flow and backend persistence/reload; saved a custom subscription variable
  and response header; exercised notification threshold validation and delete;
  checked webhook URL-required behavior and empty device-event state; opened
  HWID desktop/mobile layouts. Remaining: real Koba DEV visual review, full
  multi-page pagination/viewport coverage, external webhook receiver and
  real VPN-client import/refresh acceptance.
- The isolated `scripts/local-dev/manage.py` and Internal Playwright checks
  establish local API/DOM/layout only; they **do not** prove a real app
  refreshed, expired local credentials, disconnected a Node or showed
  correct CJK glyphs on an actual device.

**2026-12-14 follow-up interface review:** Koba DEV Frontend revision `8b91624`
was confirmed deployed and healthy. Authenticated desktop and 390px mobile
Chromium inspection identified a stale delivery-tab heading, an overflowing
empty response-rule table, and inaccessible off-screen webhook actions on
mobile. The subsequent local UI patch updates the active heading, presents
empty response rules outside the multi-column table, uses compact mobile
webhook rows with visible view/edit controls, removes redundant response
containers and corrects notification and boolean-status labels. Isolated
FastAPI/Vite DOM and webhook detail/editor interactions were rechecked
without saving to the shared DEV. Revision `28a7ac8` was subsequently
deployed to Frontend DEV: GitHub `verify` and `image` checks passed,
Coolify reported healthy, and authenticated desktop/390px mobile screenshots
confirmed the response-rule empty state and mobile webhook actions.
Backend DEV did not redeploy. Full multi-page coverage across every list,
CJK font rendering and real client refresh remain **pending**.

**2026-12-14 continued local CRUD/pagination acceptance:** Internal Playwright
on the standalone FastAPI/Vite environment added five temporary delivery
rules to the six existing rules, verified page 1 (`1–10 / 11`), page 2
(`11–11 / 11`), disabled boundary controls, and a 20-item page returning
to `1–11 / 11`. The uncommitted draft was discarded. A separate delivery
rule was created, viewed, edited, explicitly saved and checked after reload,
then deleted with confirmation and saved; the original six rules remained.
The application editor exposed a real defect: submitting its nested form
also invoked the parent subscription settings form through the React Dialog
portal, incorrectly marking the app draft saved. Stopping submit propagation
restored explicit Save/Cancel behavior. A temporary application was then
created, saved, reloaded, edited, saved/reloaded and deleted with confirmation;
the local application list returned to empty. Desktop and 390px mobile
checks also confirmed keyboard `Enter` access to an application detail,
localized boolean status, and a nine-entry default application list
loaded only as a disposable draft. No new automated tests were added.
Other list datasets beyond one page, real client imports, external receiver
interoperability and production acceptance are still separate gates.

**Visual QA caveat:** the local Internal Chromium rendered Chinese glyphs as
missing-font boxes in desktop and mobile screenshots, although DOM text and
RU/EN/FA/ZH locale-key coverage tests passed. This is **not** evidence of a
proper Chinese visual experience. Verify CJK font availability/rendering on
an actual supported client before closing visual localization acceptance.

**2026-12-17 local backend refactor evidence.** The curated SQLite suite
passed 186 tests (one skipped), including test_subscription_access.py,
test_legacy_links.py, test_subscription_uuid_access.py,
test_subscription_analytics_scope.py, test_usage_stats_query_shapes.py
and test_subscription_delivery_policy.py. The checks cover provider-first
admission, scoped reads, browser/native and migration-link response paths,
and the separation of permitted SQL statistics from client rendering.
This was not another real-client, external receiver, or deployment test.

### Core-to-WayLane synchronization and provider readiness

VPN Core keeps its commercial subscription projection and pushes
revision-fenced entitlement and policy changes to WayLane through the scoped
management API. WayLane validates the service key and revision, commits the
received state locally, and queues Node reconciliation. Core retries failed
synchronization and reads back the provider state before advancing its own
applied revision.

A public request checks the signed token, technical conditions, owner policy
and committed Core state as specified in section 2. Device and format checks
still apply after a positive response. Only the scoped synchronization API
can persist a commercial grant.

A Core sync API acknowledgement/read-back is not proof that a VPN Node has
applied its desired generation. WayLane's own Node reconciliation and
applied-generation state remain separate. The provider continues to enforce
its local status, expiry, measured traffic quota and HWID/device admission.

For an approved and compatible Xray Node, operators can explicitly queue a
[manual refresh of its managed subscription projection](node-maintenance.md#manual-synchronization-of-managed-xray-subscriptions).
This only reconciles the already-committed admission state on the selected
Node. It does not change subscription entitlements, the saved profile or
access policy; UI acknowledgement is not proof of client connectivity.

### Handoff rule

A follow-up agent must review this contract **before changing subscription
admission, response formatting, HWID or webhooks**, compare the code and tests
to the IDs above, update evidence and unresolved gaps **in the same commit**,
and not silently treat an architecture aspiration as already shipped.
This is the product meaning of Subscription Access, not a local progress
report or an independent replacement for Backend OpenAPI.

### Device event recovery and retained receipts

Device webhook delivery is at least once. The durable event ID is independent
of a sender's attempt and lease token. If the receiver accepted a delivery but
the sender lost the result, reopening the database lets the next attempt use
the same event ID and unchanged sanitized payload. Receivers must make that
ID idempotent and preserve their receipt across their own restarts. A receiver
that forgets IDs cannot be promised an exactly-once effect. Inspecting receipts
does not enqueue or replay a delivery.

Older rows may still contain protected device material. The journal's bounded
view is not a storage-retention rule. Do not remove payloads, receipts or
pending rows on the basis of age without defining sender and receiver dedupe
windows, archive visibility and treatment of outstanding retries. The
synthetic recovery scenario closes the first database engine, reopens the same
durable outbox, recovers one expired lease and verifies the already-delivered
receipt still prevents another attempt. It does not configure a live receiver
or enable a cleanup policy.

## Subscription activity

The catalogue displays the most recent accepted positive traffic delta in the browser's
local time. A subscription refresh or device event does not advance this timestamp.
Accounting stays enabled independently of owner payment policy. The Xray billing,
BlazeCore access and tunnel grant tests exercise replay, attribution and quota updates.
