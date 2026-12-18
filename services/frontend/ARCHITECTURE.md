# Frontend dependency boundaries

Keep the React/Vite SPA, route URLs, public backend contracts and local-only verification. Application dependency direction:

`app → pages → widgets → features → entities → shared`

- **App** owns initialisation, router, access policies, dashboard chrome and navigation models.
- **Pages** are lazy route entries. They compose **widgets** and lower APIs; business requests and mutations belong in a **feature**, stable read models/types in an **entity**.
- **Shared** owns neutral UI/presentation utilities, locale/theme infrastructure and transport. A module exports values from its public entry. Keep an FSD slice's internals behind `index.ts`; optional `types.ts` exports types only. Do not import a peer slice, a higher layer, a private segment, or the slice's own index from inside that slice. Inside a slice, production model, API and library modules do not import the UI segment, even for types; contract tests may assemble both.
- The generated Orval client under `src/service/api` is generator-owned; consume it from `@/shared/api/generated`. The generator's mutator location `src/service/http.ts` is a forwarding adapter, and application callers use `@/shared/api/http`. Neither is a general legacy escape hatch.

## Scope and ownership

| Area | Route API / ownership |
| --- | --- |
| App shell | `app/shell`, `app/routing`, router, root providers, neutral shared infrastructure and own-passkey feature |
| Admin and account | `/login`, `/`, `/statistics`, `/admins`, `/admin-roles`, `/api-keys`, settings except subscription settings |
| Subscription business routes | `/subscriptions`, `/subscriptions/access/**`, `/subscriptions/groups`, `/subscriptions/hosts`, `/templates/**`; keep the unified Access contract and lazy boundaries |
| Infrastructure | `/subscriptions/hosts`, `/tls-presets`, and the ordinary `/nodes/**` routes |
| Core editor, migrated last | `/nodes/cores/**`, editor UI and engine models in `features/core-editor`, lower configuration/preset entities, catalogue and assignment widgets, and `features/apply-core-profile` |

There are no deferred frontend areas. The App imports public page indexes. The Core Editor keeps engine adapters inside one feature, with its native assignment slot composed by the route from the assignment widget and apply-profile feature. This leaves node-specific state out of the editor document model and avoids peer features importing one another. Only the Orval boundary and tooling are special cases.

## Complexity reductions

The shell's sidebar now gets its permission-filtered navigation from a pure model and its touch handling from a hook (509 → 208 screen lines). The command palette separates search/filter/creation policy and its editor-only view (265 → 136 screen lines). The account menu delegates passkey I/O to its feature model and its dialog to the feature UI (371 → 239 menu lines). Numbers count module lines, not a claimed Sonar score; separation keeps rendering, branching, and I/O independently testable.

Dashboard commands load the core-editor palette only on an editor route when the palette is opened. The App seeds the typed administrator query from the protected-route loader; the API client reports a 401 for the still-current bearer, and only the App decides to clear the session and navigate. Background diagnostics do not drive navigation.

The earlier wave split settings update flow, auth actions, infrastructure routes, and subscription/group/template workflows. The editor wave separates native preset route intent, editor document operations, assignment eligibility and status, and the node's preflight/apply/rollback workflow. Public APIs expose a capability rather than a component bag; route loaders and arbiter access rules stay in App.

## Local verification

From `services/frontend`, `bun run lint:architecture` checks all application source and import forms (static imports, re-exports, type imports, CommonJS, and lazy imports). It also checks unresolved sources, allowed segments, public indexes, and cycles across the resolved graph. Inline ESLint disables do not silence it.

`bun run lint:quality` separately rejects Biome 2.6.6 Cognitive Complexity above **15** for every callable. The ESLint line-budget rule allows at most **20** source lines per ordinary callable or **100** for a recognized React component's rendering callable. It counts nonblank lexer-token lines (including signatures, multiline literals and nested implementation), skips standalone comments, and checks nested functions independently at 20 unless they themselves are components. JSX used only within a callback does not exempt a helper. Inline skip directives cannot suppress either metric. Both engines must examine exactly the approved first-party application scope; only generated Orval output and exact test/spec/support files are excluded, not existing violations or the editor. Save complete diagnostics with `bun run lint:quality --report <path>`. The project pre-commit hook uses the same gate with `--staged` to check only modified application files, reading their staged bytes from Git rather than any unstaged working copy edits.

`scripts/verify.sh` includes the architecture and quality gates and their tests, locked vendor compilation/tests, all application Bun tests, TypeScript, and the production build. With installed dependencies on Windows, run the Bun stages directly. `node tests/fsd-routes.mjs` uses local Playwright and synthetic API responses, not a real panel or node. Local testing must not modify live data or publish anything.
