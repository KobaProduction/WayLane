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
