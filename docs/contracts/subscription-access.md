# WayLane Subscription Access — product and execution contract

**Status:** normative target contract for WayLane subscription delivery; implementation
status and acceptance evidence are tracked below. **Owner:** WayLane Backend
(`services/backend/app/operation/subscription.py`, `app/subscription/`,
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
   device events and webhook delivery. `Subscriptions → List / Groups / Hosts`
   remain in the same product navigation area.
2. **One source of truth:** `settings.subscription`. Its
   `rules` (`SubRule`), `manual_sub_request`, `response_headers`,
   `browser_display`, `response_policy` and `device_events` are one
   configuration document; updates use `GET/PUT /api/subscription-access`,
   an ETag and one database transaction. An ETag protects against *two
   browser tabs of one administrator*, not only multi-admin deployments.
   Other generic-settings APIs cannot write subscription config.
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

## 2. Request pipeline and required order

The following describes the **target logical sequence**. Cheap client
classification may happen before token lookup so a denial can later be
rendered appropriately; no client-supplied field may grant access.

1. **Classify presentation.** Inspect User-Agent, Accept and explicit
   format path. Choose browser HTML vs a native VPN client; identify format
   (`links`, `links_base64`, Clash/Meta, sing-box, Xray, WireGuard, etc.)
   using ordered `SubRule` rules, or an explicitly allowed manual format.
   Unknown clients receive a configurable unsupported-client outcome.
2. **Validate subscription identity.** Verify token signature/nonce and
   subscription UUID. Invalid, revoked or nonexistent tokens are HTTP 404;
   never return a misleading successful subscription for an untrusted URL.
3. **Check local technical and commercial admission.** After validating the
   token and loading the WayLane record, enforce provider-owned `status`,
   expiry and traffic quota first. These checks are final and never invoke or
   defer to an external service. Then evaluate the committed local
   `entitlement`. If it allows access, no external request is made. If it
   denies access and the operator enabled `commercial_access_webhook`,
   WayLane sends the subscription UUID to that configured webhook with the
   shared HMAC signature: `204` grants only the commercial gate for this
   request, `403` preserves the denial, and timeout, invalid signature or any
   unexpected response fails closed with `503`. No allow is cached and no
   local entitlement is mutated by the response. If the webhook is
   disabled/unconfigured, the local denial stands. Client-block, format and
   HWID/device rules remain provider-owned and cannot be bypassed by an
   external commercial allow. Core-managed entitlement/policy updates
   continue through the separate revision-fenced management API and trigger
   Node reconciliation. The sync API acknowledgement is not proof that a Node
   has applied its generation. Standalone subscriptions retain the local
   entitlement/DEV gate. A positive Core-owned revision prevents the
   standalone DEV unpaid bypass.

   The conditional commercial check and asynchronous device-event delivery are
   independent webhook settings in the same Subscription Access document.
   Commercial settings are `commercial_access_webhook.enabled`,
   `webhook_url`, `timeout_seconds` and `allow_private_network`; device
   delivery uses `device_events.webhook_enabled`, `webhook_url` and
   `allow_private_network`. Neither destination URL is an environment
   variable. Both private-network permissions default to `false`; an operator
   must explicitly enable them for a trusted internal receiver. HTTP is allowed
   only for an explicitly approved internal/private destination. Loopback,
   link-local, reserved, multicast and unspecified destinations remain
   prohibited outside the local test override. Public webhook destinations
   require HTTPS. The shared `WAYLANE_DEVICE_WEBHOOK_SECRET` remains a
   protected runtime HMAC secret, not a destination setting.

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
6. **Emit device events.** Register `device.added` / `device.updated`
   atomically with the device change, then enqueue signed outbound webhook
   delivery. Rejected new devices may produce
   `device.limit_reached`, rate-limited per subscription, without
   exposing rejected HWID. Deletion/reset have their own events.
   Delivery is at-least-once with retry, lease and receiver deduplication
   by event ID. The receiving app owns Telegram/user notifications; WayLane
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
metadata/HEAD. Only public subscription GET (auto or explicitly allowed
format) may use the inert presentation after denial.

## 3. Response policy and client behavior

Each rule specifies `reason`, User-Agent matching, active/inactive state,
`http_error` vs `notice_200`, optional safe static HTTP headers, and
translated title/lines. First active match wins. No global policy off
switch; unmatched requests retain the real HTTP failure. All operator
rules are stored within the one subscription configuration.

- **Normal denial:** actual 403/404/406/429 response, optional localized
  text and allowed headers. Browser-denial HTML retains the actual status,
  escapes user-provided text and disables caching.
- **Inert 200 notice:** explicitly chosen for a compatible *text-link*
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
  commercially refused. For Happ, a configured `payment_required`,
  `subscription_expired` or `commercial_denied` rule **may** present
  inert HTTP 200 instead of 403. This must not register another device,
  expose a working host, bypass a Core decision or grant privileges.
- **Device decline:** strict HWID missing and device limit have separate
  reasons. A compatible client can receive inert 200, while Clash/sing-box
  can retain HTTP 403 with a meaningful message.
- **Unsupported client:** operator can explain that the client is
  unsupported and recommend configured apps (Happ, V2RayTun, etc.).
  Successful notice replacement is possible **only with a known safe
  client-readable representation after token/admission validation**. An
  unknown client has no guaranteed parseable output; never promise its
  software imported the message. An unauthenticated 404 cannot be upgraded
  to a working configuration or used for token enumeration.
- **Headers and announcements:** preserve native profile-title,
  subscription-userinfo, update interval, support URL and client-specific
  announcement conventions. Never permit policy-defined headers to
  override authentication, transport, cache security, cookies, content
  type/length or CSP. Do not misrepresent YAML/JSON as a text-link list.
- **Localization:** `Accept-Language` selects supported languages
  (`en`, `ru`, `fa`, `zh`); an explicit future mobile locale input
  may be added as part of the public client contract. When the requested
  locale is absent, use **English**, not whichever language happens to
  exist. Every configured notice reason needs an English fallback, or a
  safe builtin English text for that reason. No silent Russian fallback.

### Required denial matrix

| Reason / decision | Default HTTP | Optional inert 200 | Required boundaries |
| --- | --- | --- | --- |
| Missing/invalid token | 404 | **No** | No subscription identity, no content |
| Payment required | 403 | Yes, compatible link client | No usable nodes or admission |
| Core-synchronized entitlement denied | 403 | Yes, compatible link client | The committed local entitlement is authoritative for delivery |
| Expired, disabled or suspended | 403 | Yes, compatible link client | Must keep actual access denied |
| Traffic exhausted | 403 | Yes, compatible link client | No more usable traffic/config |
| Required HWID missing | 403 | Yes, compatible link client | Never admit unknown device |
| New HWID over limit | 403 | Yes, compatible link client | Limit event, no extra device |
| Unsupported client/format | 406 | Conditional; see above | Never return usable config |
| Explicit client block | 403 | Only if rule allows | User-Agent is not secure identity |
| Rate limited | 429 | Conservative, rule-based | Rate limiting not bypassed |
| Core synchronization unavailable | No effect on already-committed local access; if a configured fallback check is needed, its 503 is returned | N/A | Normal locally allowed requests do not call Core; local denials call the configured webhook only when enabled |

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
  Delivery/Headers, Client responses, HWID, Device events/Webhook and
  Notifications as applicable. Navigation follows existing RBAC; a single
  administrator should not require artificial user-to-admin bindings to
  access these controls.
- `GET/PUT /api/subscription-access` is the authoritative document with
  optimistic ETag conflict `409`. Generic `/api/settings` cannot modify
  subscription config. Preview is non-authoritative and must label itself as
  a simulation, not an actual client refresh.
- The effective device limit is computed from per-subscription, global and
  inherited role settings; the decision must be the same for auto and
  explicit formats. No second user/device database.
- The response-policy `rate_limited` reason can present an upstream HTTP 429,
  but WayLane currently has **no native subscription refresh rate limiter**.
  Do not invent a threshold or key (IP, token, or device); if request
  throttling becomes a product requirement, define its scope and limits before
  implementing it. Traffic quotas and HWID caps are separate controls.
- `subscription_device_events` outbox records events. It must not be used
  as a second configuration source; webhook delivery settings reside in
  `settings.subscription.device_events`.
- Historical schema migrations are retained for lineage, but deprecated
  tables, routes, bot integration and editor are not runtime fallbacks.

## 6. Required acceptance and evidence

**No green-test count equals full product acceptance.** Each entry is
independently verified; pending entries remain pending across agent handoffs.

| ID | Acceptance scenario | Current evidence / status |
| --- | --- | --- |
| SA-01 | Signed valid link; native Happ/V2RayTun/ClientHub/Clash/Meta/sing-box plus explicit formats contain actual syntactically valid nodes | HTTP integration `tests/api/test_subscription_access.py` passed on synthetic Core; actual imported devices not accepted |
| SA-02 | Invalid token 404; locally synchronized commercial entitlement and technical denials remain 403 | HTTP integration `tests/api/test_subscription_uuid_access.py` verifies active and suspended entitlement across public token surfaces; conditional external commercial webhook is called only when local entitlement denies and is configured |
| SA-03 | A locally denied payment-required/suspended entitlement conditionally checks the configured external commercial webhook; signed 204 allows only this request, 403 denies, and 503 fails closed. Compatible Happ may receive only configured inert 200 for a denial | Local WayLane entitlement and response-policy integration tests passed; real Happ refresh pending |
| SA-04 | Expired/traffic/blocked/unsupported/rate-limited reasons with correct status, custom notice, language, no usable nodes | **HTTP verified for payment/HWID/expiry/traffic and unsupported client; engine verified for client block, locally synchronized entitlement, generic and upstream 429 presentation.** Native subscription refresh rate limiting is not implemented and needs an explicit threshold/identity policy before development |
| SA-05 | Strict per-subscription HWID requires identification, admits known device, atomically adds new one under cap | **HTTP verified**: a positive cap requires HWID even with `forced=false` and on manual format; anonymous browser and `/apps` return no import URLs; known HWID is admitted; real devices not tested |
| SA-06 | `device.added` / `device.updated` / `device.limit_reached` delivery with dedupe/retry | Local outbox and signed receiver tests passed; external receiver interoperability pending |
| SA-07 | Browser controls affect rendered HTML, including metadata-off/config-only, links-off, apps-on; no import URL bypass | **HTTP verified:** metadata visibility, support link remains independently visible when announcement URL is hidden, independent announcement text/link, app list, config/QR and `/apps` import URL gates follow the same browser/HWID policy |
| SA-08 | Uniform refusal presentation for auto/explicit/HEAD/info/raw/apps/usage where meaningful | **HTTP verified:** native GET/explicit paths may replace a denial with inert notice; HEAD/info/raw/apps/usage retain actual commercial `403` even when native GET has a notice rule. Accept tests cover RFC qvalue syntax, most-specific media ranges, HTML/plain-text preference, `q=0` and wildcard fallback |
| SA-09 | Requested locale missing -> English; if English absent, enforce/supply English fallback | **Implemented and tested:** response-policy model requires English text; all other languages fall back only to English, Frontend blocks saving incomplete locales |
| SA-10 | Unsupported client gets useful installation recommendation in safe available representation | **HTTP verified:** unknown User-Agent with valid token gets default 406 or explicitly configured inert Base64 200 (recommend Happ/V2RayTun); invalid token stays 404. Real unknown applications may reject Base64 and require device acceptance |
| SA-11 | Combined settings use one owner, one persistence document, stale ETag 409, no old runtime APIs | Implemented and tested; production/deployment not claimed |
| SA-12 | Real client imports and refreshes inert 200, displays message and drops obsolete nodes | **Pending actual Happ/V2RayTun device acceptance** |

**Evidence owners (keep these aligned with the acceptance IDs):**

- `services/backend/tests/api/test_subscription_access.py` — public signed
  token, synthetic valid formats, strict HWID, browser visibility,
  payment/expiry/traffic denial, unknown-client notice and auxiliary routes.
- `services/backend/tests/test_subscription_delivery_policy.py` —
  response-rule matching, inert payload safety, language fallback, refusal
  reason matrix and prohibited header/status combinations.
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

### Core-to-WayLane synchronization and provider readiness

VPN Core keeps its commercial subscription projection and pushes
revision-fenced entitlement and policy changes to WayLane through the scoped
management API. WayLane validates the service key and revision, commits the
received state locally, and queues Node reconciliation. Core retries failed
synchronization and reads back the provider state before advancing its own
applied revision.

A public `/sub` request validates the WayLane token and evaluates the
committed local entitlement first. If it allows access, Core is not contacted.
Only a local entitlement denial can trigger the optional commercial access
webhook configured in the Subscription Access UI. The signed request contains
the canonical subscription UUID; Core `204` allows the commercial gate for
this request only, `403` denies, and timeout/invalid signature/unexpected
response returns `503`. No allow is cached and no local entitlement is
mutated. When the webhook is disabled or not configured, the local denial
stands. The shared HMAC signing secret remains a protected runtime secret;
the endpoint URL, timeout and private-network permission are UI settings.

A successful external commercial check does not override WayLane's own
provider status, expiry, traffic quota, format, client-block or HWID/device
checks. Core synchronization may also be pending; the last committed local
state remains the first decision source, and the fallback check is used only
for a local commercial denial.

A Core sync API acknowledgement/read-back is not proof that a VPN Node has
applied its desired generation. WayLane's own Node reconciliation and
applied-generation state remain separate. The provider continues to enforce
its local status, expiry, measured traffic quota and HWID/device admission.

### Handoff rule

A follow-up agent must review this contract **before changing subscription
admission, response formatting, HWID or webhooks**, compare the code and tests
to the IDs above, update evidence and unresolved gaps **in the same commit**,
and not silently treat an architecture aspiration as already shipped.
This is the product meaning of Subscription Access, not a local progress
report or an independent replacement for Backend OpenAPI.
