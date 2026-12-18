# Scoped management MCP (opt-in)

The DEV backend ships the management resource disabled. The frontend's bundled
reverse proxy sends only `/mcp` and `/.well-known/oauth-protected-resource/mcp`
to Backend; the standalone SPA requires its separate ingress. Shipping it does
not provision an identity provider, issue tokens or change any running node.

To enable the separate resource, an operator needs a trusted HTTPS OAuth issuer,
its introspection endpoint and confidential credentials, a canonical HTTPS
resource ending in `/mcp`, and an explicit allowlist of client IDs. The values
are backend-only `WAYLANE_MCP_*` environment settings listed in the backend
Compose file. Never put secrets in frontend variables or Git. An enabled but
incomplete configuration fails validation. Tokens are short-lived and checked
for issuer, audience, client, action and target grants.

**What is implemented:** scoped metadata reads, local validation / synthetic
subscription rendering, typed proposal preview and a bounded stored proposal
to change the reload grace interval on one saved BlazeCore document. Only the
authenticated panel owner may confirm the exact revision and fingerprint. The
result is a new saved revision, never an update to a live node. Node assignment
is preview only. A receipt lookup after uncertain completion reads status;
it cannot apply a decision twice. These are not live traffic measurements,
payment operations or arbitrary network tests.

## Final local integration acceptance

Use the repository's final acceptance with `WAYLANE_MCP_BROWSER_ACCEPTANCE=1`
in the backend test environment and the same checkout's production frontend
built with `VITE_BASE_API=/` and pinned Playwright Chromium installed.
`tests/test_scoped_mcp_acceptance.py` combines the official SDK and a synthetic
issuer with the real production browser UI, real API routes and a new temporary
SQLite database on a private loopback port. It only suppresses the response to
the authenticated owner after the server commits: one POST, one receipt read,
one new saved revision and no change to the synthetic node. The fixture
does not use a remote identity provider or exercise the deployment ingress.

Treat this separately from an authorized DEV ingress acceptance. With MCP
disabled, prove the exact resource and metadata routes return 404 rather than
the SPA while ordinary app and API routes remain usable. For an explicitly
authorized isolated trial, configure the test issuer and grants for **one**
test document. Verify canonical HTTPS metadata and the unauthorized challenge,
then inspect that synthetic document only. Check both frontend and backend
build identities. Do not enable MCP on DEV, or use live subscriptions or
nodes, merely to reproduce the local browser scenario.
