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
   still require authoritative signed Core admission. Existing Admin
   ownership/RBAC relationships are a separate architecture topic; the
   subscription delivery module does not introduce additional admins.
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
3. **Check commercial and technical admission.** Resolve authoritative
   Core entitlement (when Core-managed), payment status, expiry, traffic,
   disabled/suspended state, and client-specific block rules.
   Commercial `403` is a denial decision even when response presentation
   later chooses an inert `200`. Core admission unavailable/transport
   failure is `503` and **must not** be converted to `200`. Core-owned
   checks cannot be bypassed by standalone DEV testing flags.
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
| Core access denied | 403 | Yes, compatible link client | Signed Core 403 remains authoritative |
| Expired, disabled or suspended | 403 | Yes, compatible link client | Must keep actual access denied |
| Traffic exhausted | 403 | Yes, compatible link client | No more usable traffic/config |
| Required HWID missing | 403 | Yes, compatible link client | Never admit unknown device |
| New HWID over limit | 403 | Yes, compatible link client | Limit event, no extra device |
| Unsupported client/format | 406 | Conditional; see above | Never return usable config |
| Explicit client block | 403 | Only if rule allows | User-Agent is not secure identity |
| Rate limited | 429 | Conservative, rule-based | Rate limiting not bypassed |
| Commercial Core unavailable | 503 | **No** | Fail closed, no cached allow |

## 4. Browser presentation contract

For validated subscriptions, a browser receives an informational HTML page.
Operators can independently toggle subscription UUID, status, traffic limit,
traffic used, expiry/hold dates, announcement, profile title, support link,
recommended applications and configuration links/QR. The chosen values
must be reflected in the HTML itself, not just the admin form. Hiding
configuration links also hides all alternate import URLs. Future independent
visibility of particular social links/usernames, custom text sections and
client-specific download links belongs **here**, not in a second Firewall
settings screen. Browser config copying remains subject to device policy;
presentation visibility is not an entitlement grant.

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
| SA-02 | Invalid token 404, Core commercial 403/503 fail closed | `test_core_commercial_authorization.py` and HTTP checks passed |
| SA-03 | Configured payment-required/Core denial to Happ returns only inert 200; Clash/browser retain HTTP denial | HTTP `tests/api/test_subscription_access.py` + signed Core unit integration passed; real Happ refresh pending |
| SA-04 | Expired/traffic/blocked/unsupported/rate-limited reasons with correct status, custom notice, language, no usable nodes | **HTTP verified for payment/HWID/expiry/traffic and unsupported client; engine verified for client block, Core, generic and rate-limit reasons.** Full HTTP rate-limit acceptance still pending |
| SA-05 | Strict per-subscription HWID requires identification, admits known device, atomically adds new one under cap | **HTTP verified**: a positive cap requires HWID even with `forced=false` and on manual format; anonymous browser shows metadata but not config links; real devices not tested |
| SA-06 | `device.added` / `device.updated` / `device.limit_reached` delivery with dedupe/retry | Local outbox and signed receiver tests passed; external receiver interoperability pending |
| SA-07 | Browser controls affect rendered HTML, including metadata-off/config-only, links-off, apps-on; no import URL bypass | HTML integration switches tested; independent social-field toggles not implemented |
| SA-08 | Uniform refusal presentation for auto/explicit/HEAD/info/raw/apps/usage where meaningful | **HTTP verified:** native GET/explicit paths may replace a denial with inert notice; HEAD/info/raw/apps/usage retain actual commercial `403` even when native GET has a notice rule |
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
- `services/backend/tests/test_core_commercial_authorization.py` —
  authoritative signed Core 204/403/503 behavior and denial-only presentation.
- `services/backend/tests/test_subscription_device_events.py` plus
  `test_device_webhook_receiver_integration.py` — durable registration
  events, delivery signing/retry and limit notification behavior.
- `services/frontend/src/features/subscriptions/response-policy-contract.test.ts`
  and locale coverage tests — editor validation and RU/EN/FA/ZH labels.
- The isolated `scripts/local-dev/manage.py` and Internal Playwright checks
  establish local API/DOM/layout only; they **do not** prove a real app
  refreshed, expired local credentials, disconnected a Node or showed
  correct CJK glyphs on an actual device.

**Visual QA caveat:** the local Internal Chromium rendered Chinese glyphs as
missing-font boxes in desktop and mobile screenshots, although DOM text and
RU/EN/FA/ZH locale-key coverage tests passed. This is **not** evidence of a
proper Chinese visual experience. Verify CJK font availability/rendering on
an actual supported client before closing visual localization acceptance.

### Handoff rule

A follow-up agent must review this contract **before changing subscription
admission, response formatting, HWID or webhooks**, compare the code and tests
to the IDs above, update evidence and unresolved gaps **in the same commit**,
and not silently treat an architecture aspiration as already shipped.
This is the product meaning of Subscription Access, not a local progress
report or an independent replacement for Backend OpenAPI.
